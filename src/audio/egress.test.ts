import { request } from "node:http";
import { describe, expect, it } from "vitest";
import {
  fetchGuarded,
  guardedLookup,
  isAllowedHost,
  isPublicAddress,
  resolvePublic,
  startEgressProxy,
} from "./egress.js";
import type { Resolve } from "./egress.js";

const resolvesTo =
  (...addresses: string[]): Resolve =>
  () =>
    Promise.resolve(
      addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
    );

describe("isPublicAddress", () => {
  it("allows public IPv4 and IPv6", () => {
    for (const address of [
      "8.8.8.8",
      "142.250.185.78",
      "2a00:1450:4001:82a::200e",
      "2606:4700::1",
    ]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });

  it("refuses private, loopback, link-local and reserved IPv4", () => {
    for (const address of [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "198.18.0.1",
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
  });

  it("refuses loopback, local and IPv4-embedding IPv6", () => {
    for (const address of [
      "::1",
      "::",
      "fe80::1",
      "fc00::1",
      "fd12:3456::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:8.8.8.8",
      "64:ff9b::a00:1",
      "2002:7f00:1::",
      "2001:db8::1",
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
  });

  it("refuses things that aren't addresses", () => {
    for (const address of ["", "localhost", "127.1", "0x7f000001", "2130706433"]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
  });
});

describe("isAllowedHost", () => {
  const domains = ["youtube.com", "googlevideo.com"];

  it("allows the domains and their subdomains", () => {
    for (const host of [
      "youtube.com",
      "www.youtube.com",
      "rr3---sn-abc.googlevideo.com",
      "WWW.YOUTUBE.COM.",
    ]) {
      expect(isAllowedHost(host, domains), host).toBe(true);
    }
  });

  it("refuses look-alikes and IP literals", () => {
    for (const host of [
      "evilyoutube.com",
      "youtube.com.evil.example",
      "googlevideo.co",
      "127.0.0.1",
      "[::1]",
    ]) {
      expect(isAllowedHost(host, domains), host).toBe(false);
    }
  });
});

describe("resolvePublic", () => {
  it("passes names whose addresses are all public", async () => {
    expect(await resolvePublic("a.example", resolvesTo("8.8.8.8", "2606:4700::1"))).toHaveLength(2);
  });

  it("refuses a name if any address is internal (DNS pointing inside)", async () => {
    expect(await resolvePublic("a.example", resolvesTo("8.8.8.8", "10.0.0.5"))).toBeNull();
    expect(await resolvePublic("a.example", resolvesTo("::ffff:127.0.0.1"))).toBeNull();
    expect(await resolvePublic("a.example", resolvesTo())).toBeNull();
  });
});

describe("guardedLookup", () => {
  const lookup = (resolve: Resolve, all: boolean) =>
    new Promise<{ error: Error | null; result: unknown }>((done) => {
      guardedLookup(resolve)("a.example", { all }, (error, result) => done({ error, result }));
    });

  it("hands out public addresses, singly or all", async () => {
    expect((await lookup(resolvesTo("8.8.8.8"), false)).result).toBe("8.8.8.8");
    expect((await lookup(resolvesTo("8.8.8.8", "1.1.1.1"), true)).result).toHaveLength(2);
  });

  it("fails for internal addresses", async () => {
    const { error } = await lookup(resolvesTo("169.254.169.254"), false);
    expect(error?.message).toMatch(/doesn't download from/);
  });
});

describe("fetchGuarded", () => {
  const options = { allowedHosts: ["myinstants.com"], maxBytes: 1024, timeoutMs: 1000 };

  it("refuses plain HTTP and hosts off the list before connecting", async () => {
    await expect(fetchGuarded(new URL("http://www.myinstants.com/"), options)).rejects.toThrow(
      /doesn't download from/,
    );
    await expect(fetchGuarded(new URL("https://example.com/"), options)).rejects.toThrow(
      /doesn't download from/,
    );
    await expect(fetchGuarded(new URL("https://127.0.0.1/"), options)).rejects.toThrow(
      /doesn't download from/,
    );
  });

  it("refuses an allowed name that resolves inside", async () => {
    await expect(
      fetchGuarded(new URL("https://www.myinstants.com/"), {
        ...options,
        resolve: resolvesTo("10.0.0.7"),
      }),
    ).rejects.toThrow(/doesn't download from/);
  });
});

describe("startEgressProxy", () => {
  /** Sends a CONNECT through the proxy and returns the status line's code. */
  const connectThrough = (proxyUrl: string, target: string) =>
    new Promise<number>((resolve, reject) => {
      const { hostname, port } = new URL(proxyUrl);
      request({ hostname, port, method: "CONNECT", path: target })
        .on("connect", (response, socket) => {
          socket.destroy();
          resolve(response.statusCode ?? 0);
        })
        .on("error", reject)
        .end();
    });

  it("refuses hosts off the list, other ports, IP literals and internal addresses", async () => {
    const proxy = await startEgressProxy({
      allowedHosts: ["youtube.com"],
      maxBytes: 1024,
      resolve: resolvesTo("10.1.2.3"),
    });
    try {
      expect(await connectThrough(proxy.url, "example.com:443")).toBe(403);
      expect(await connectThrough(proxy.url, "www.youtube.com:80")).toBe(403);
      expect(await connectThrough(proxy.url, "127.0.0.1:443")).toBe(403);
      // On the list, but resolving to a private address.
      expect(await connectThrough(proxy.url, "www.youtube.com:443")).toBe(403);
      expect(proxy.refused).toHaveLength(4);
    } finally {
      await proxy.close();
    }
  });

  it("refuses plain-HTTP proxying", async () => {
    const proxy = await startEgressProxy({ allowedHosts: ["youtube.com"], maxBytes: 1024 });
    try {
      const { hostname, port } = new URL(proxy.url);
      const status = await new Promise<number>((resolve, reject) => {
        request({ hostname, port, path: "http://www.youtube.com/" }, (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        })
          .on("error", reject)
          .end();
      });
      expect(status).toBe(403);
    } finally {
      await proxy.close();
    }
  });
});
