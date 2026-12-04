import { MAX_UPLOAD_BYTES } from "./import.js";
import { ImportError } from "./process.js";

// Uploaded files arrive as links to Discord's CDN, which expire: download right away (S4).
// Only Discord's own hosts. Links people paste go through url-import.ts and egress.ts (S9).

const DISCORD_CDN_HOSTS = new Set(["cdn.discordapp.com", "media.discordapp.net"]);
const DOWNLOAD_TIMEOUT_MS = 20_000;

export async function downloadAttachment(url: string, reportedSize: number): Promise<Buffer> {
  if (reportedSize > MAX_UPLOAD_BYTES) {
    throw new ImportError(
      "tooLarge",
      `The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`,
    );
  }
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || !DISCORD_CDN_HOSTS.has(parsed.hostname)) {
    throw new Error(`Refusing to download from ${parsed.hostname}`);
  }

  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  try {
    const response = await fetch(parsed, { signal });
    if (!response.ok || !response.body) throw failed();
    // Stop as soon as it grows past the cap, whatever the reported size said.
    const chunks: Uint8Array[] = [];
    let total = 0;
    // Node's fetch body is async-iterable; the DOM-less lib types don't say so.
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.byteLength;
      if (total > MAX_UPLOAD_BYTES) {
        throw new ImportError(
          "tooLarge",
          `The file is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`,
        );
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } catch (error) {
    // Network errors and timeouts, during the request or the body.
    if (error instanceof ImportError) throw error;
    if (signal.aborted) throw new ImportError("timeout", "Downloading the file took too long.");
    throw failed();
  }
}

function failed(): ImportError {
  return new ImportError("unreadable", "Couldn't download the file from Discord. Try again.");
}
