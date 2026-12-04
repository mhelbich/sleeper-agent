import { lookup as dnsLookup } from "node:dns/promises";
import { createServer, type IncomingMessage } from "node:http";
import { get } from "node:https";
import { BlockList, connect, isIP, type LookupFunction, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { ImportError } from "./process.js";

// S9: URL import must not become a way into internal services (other containers on the Coolify
// network, the host, a metadata endpoint). Every outgoing connection for a URL import goes
// through here: HTTPS only, to an allowlisted domain, and only when every address the name
// resolves to is public. The check happens at connect time, on the address actually connected
// to, so a name that resolves differently on a second lookup (DNS rebinding) can't slip past.
//
// Node's own requests use `guardedLookup`; yt-dlp is pointed at `startEgressProxy`, which
// applies the same checks to each CONNECT and caps the bytes it lets through.

// One list per family: a BlockList checks IPv4 addresses against IPv6 rules too (as
// ::ffff:a.b.c.d), so the IPv4-mapped rule below would otherwise block every IPv4 address.
const blockedV4 = new BlockList();
const blockedV6 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // also Docker's default networks
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  blockedV4.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 127], // unspecified and loopback
  ["::ffff:0:0", 96], // IPv4-mapped: would reach any IPv4 address
  ["::ffff:0:0:0", 96], // IPv4-translated
  ["64:ff9b::", 96], // NAT64, embeds IPv4
  ["64:ff9b:1::", 48],
  ["100::", 64], // discard
  ["2001::", 23], // IETF assignments, Teredo included
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4, embeds IPv4
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
] as const) {
  blockedV6.addSubnet(network, prefix, "ipv6");
}

/** Whether an IP address is on the public internet. Anything unparseable is not. */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 0) return false;
  return version === 4 ? !blockedV4.check(address, "ipv4") : !blockedV6.check(address, "ipv6");
}

/** Whether `hostname` is one of `domains` or a subdomain of one. IP literals never are. */
export function isAllowedHost(hostname: string, domains: readonly string[]): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (isIP(host.replace(/^\[|\]$/g, "")) !== 0) return false;
  return domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export type Resolve = (hostname: string) => Promise<{ address: string; family: number }[]>;

const systemResolve: Resolve = (hostname) => dnsLookup(hostname, { all: true });

/** A name's addresses, or null if any of them isn't public (then none is used). */
export async function resolvePublic(
  hostname: string,
  resolve: Resolve = systemResolve,
): Promise<{ address: string; family: number }[] | null> {
  const addresses = await resolve(hostname);
  if (addresses.length === 0) return null;
  return addresses.every((entry) => isPublicAddress(entry.address)) ? addresses : null;
}

const refused = (what: string) =>
  new ImportError(
    "unsupported",
    `That link leads somewhere the bot doesn't download from (${what}).`,
  );

/** A `lookup` for node:net/https that only ever hands out public addresses. */
export function guardedLookup(resolve: Resolve = systemResolve): LookupFunction {
  return (hostname, options, callback) => {
    resolvePublic(hostname, resolve).then(
      (addresses) => {
        if (!addresses) return callback(refused(hostname), "", 4);
        if (options.all) return callback(null, addresses);
        const first = addresses[0]!;
        callback(null, first.address, first.family);
      },
      (error: NodeJS.ErrnoException) => callback(error, "", 4),
    );
  };
}

export interface FetchOptions {
  allowedHosts: readonly string[];
  maxBytes: number;
  timeoutMs: number;
  resolve?: Resolve;
}

const MAX_REDIRECTS = 3;

/** GETs an HTTPS URL on an allowed host, following a few redirects that stay allowed. */
export async function fetchGuarded(url: URL, options: FetchOptions): Promise<Buffer> {
  const signal = AbortSignal.timeout(options.timeoutMs);
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (current.protocol !== "https:" || !isAllowedHost(current.hostname, options.allowedHosts)) {
      throw refused(current.hostname);
    }
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get(
        current,
        {
          lookup: guardedLookup(options.resolve),
          signal,
          headers: { "user-agent": "sleeper-agent (Discord bot)" },
        },
        resolve,
      ).on("error", reject);
    }).catch((error: unknown) => {
      throw networkError(error, signal);
    });

    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400 && response.headers.location) {
      response.resume();
      if (!URL.canParse(response.headers.location, current.href)) {
        throw new ImportError("unreadable", "That link redirects somewhere invalid.");
      }
      current = new URL(response.headers.location, current);
      continue;
    }
    if (status === 404 || status === 410) {
      response.resume();
      throw new ImportError("unavailable", "There's nothing at that link (anymore).");
    }
    if (status !== 200) {
      response.resume();
      throw new ImportError("unreadable", `The site answered with an error (HTTP ${status}).`);
    }
    // The body can time out or break off too, not just the connection.
    return await readCapped(response, options.maxBytes).catch((error: unknown) => {
      throw networkError(error, signal);
    });
  }
  throw new ImportError("unreadable", "That link redirects too often.");
}

/** What the user is told about a failed request, instead of "Something went wrong". */
function networkError(error: unknown, signal: AbortSignal): Error {
  if (error instanceof ImportError) return error;
  if (signal.aborted) return new ImportError("timeout", "The site took too long to answer.");
  return new ImportError("unreadable", "Couldn't reach that site. Try again later.");
}

async function readCapped(stream: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > maxBytes) {
      stream.destroy();
      throw new ImportError(
        "tooLarge",
        `The download is larger than ${maxBytes / 1024 / 1024} MB.`,
      );
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export interface EgressProxy {
  /** For yt-dlp's `--proxy`. */
  url: string;
  /** Targets it refused, for the log. */
  refused: string[];
  /** Whether the byte cap cut a connection. */
  exceeded: () => boolean;
  close: () => Promise<void>;
}

/**
 * A one-use HTTP CONNECT proxy on 127.0.0.1 for a single yt-dlp run. Tunnels only to port 443
 * on allowed hosts whose addresses are all public, and stops once `maxBytes` came back in total.
 * Plain-HTTP proxy requests are refused, so everything stays TLS to the real host.
 */
export async function startEgressProxy(options: {
  allowedHosts: readonly string[];
  maxBytes: number;
  resolve?: Resolve;
}): Promise<EgressProxy> {
  const sockets = new Set<Socket | Duplex>();
  const refusedTargets: string[] = [];
  let received = 0;
  let exceeded = false;

  const server = createServer((request, response) => {
    refusedTargets.push(request.url ?? "");
    response.writeHead(403).end();
  });
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("connect", (request: IncomingMessage, client: Duplex, head: Buffer) => {
    client.on("error", () => client.destroy());
    const target = /^([^:[\]]+):(\d+)$/.exec(request.url ?? "");
    const host = target?.[1] ?? "";
    const deny = () => {
      refusedTargets.push(request.url ?? "");
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    };
    if (!target || target[2] !== "443" || !isAllowedHost(host, options.allowedHosts)) {
      return deny();
    }
    resolvePublic(host, options.resolve).then(
      (addresses) => {
        if (!addresses || exceeded) return deny();
        const upstream = connect({ host: addresses[0]!.address, port: 443 });
        sockets.add(upstream);
        const stop = () => {
          upstream.destroy();
          client.destroy();
        };
        upstream.on("close", () => sockets.delete(upstream));
        upstream.on("error", stop);
        client.on("close", stop);
        upstream.on("connect", () => {
          client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length > 0) upstream.write(head);
          upstream.on("data", (chunk: Buffer) => {
            received += chunk.length;
            if (received > options.maxBytes) {
              exceeded = true;
              stop();
            }
          });
          upstream.pipe(client);
          client.pipe(upstream);
        });
      },
      () => deny(),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("proxy has no port");

  return {
    url: `http://127.0.0.1:${address.port}`,
    refused: refusedTargets,
    exceeded: () => exceeded,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
