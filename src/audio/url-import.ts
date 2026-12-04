import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SoundSource } from "../core/input.js";
import { MAX_UPLOAD_BYTES } from "./import.js";
import { fetchGuarded, startEgressProxy } from "./egress.js";
import { logEvent } from "../log.js";
import { ImportError, run } from "./process.js";

// URL import (docs/adr/0005; S9). The link was reduced to an ID by parseSoundUrl; the URLs
// fetched here are built from that ID, and every connection goes through egress.ts.

/** Longest video we download audio from, and the most its audio may weigh (S4). */
export const MAX_VIDEO_S = 600;
export const MAX_URL_AUDIO_BYTES = 12 * 1024 * 1024;

const MYINSTANTS_HOSTS = ["myinstants.com"];
/** What yt-dlp's YouTube extractor talks to: pages and API, player JS, the media itself. */
const YOUTUBE_HOSTS = ["youtube.com", "googlevideo.com", "ytimg.com", "googleapis.com"];
/** Pages, API calls and player JS on top of the audio. */
const YOUTUBE_OVERHEAD_BYTES = 12 * 1024 * 1024;
const PAGE_MAX_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const YT_DLP_TIMEOUT_MS = 90_000;

export interface Downloaded {
  audio: Buffer;
  /** Where the import should start unless the form says otherwise (YouTube's `t=`). */
  startMs?: number;
}

export async function downloadFromSource(source: SoundSource): Promise<Downloaded> {
  return source.kind === "myinstants"
    ? { audio: await downloadMyInstants(source.slug) }
    : {
        audio: await downloadYouTube(source.videoId),
        ...(source.startMs !== undefined && { startMs: source.startMs }),
      };
}

async function downloadMyInstants(slug: string): Promise<Buffer> {
  const fetchOptions = { allowedHosts: MYINSTANTS_HOSTS, timeoutMs: FETCH_TIMEOUT_MS };
  const page = await fetchGuarded(new URL(`https://www.myinstants.com/en/instant/${slug}/`), {
    ...fetchOptions,
    maxBytes: PAGE_MAX_BYTES,
  });
  // The page's own sound; the other /media/sounds/ links on it are related sounds.
  const meta = /<meta\s+property="og:audio"\s+content="([^"]+)"/.exec(page.toString("utf8"));
  const audioUrl = meta ? URL.parse(meta[1]!) : null;
  if (
    !audioUrl ||
    audioUrl.protocol !== "https:" ||
    audioUrl.hostname !== "www.myinstants.com" ||
    !audioUrl.pathname.startsWith("/media/sounds/")
  ) {
    throw new ImportError("unreadable", "Couldn't find the sound on that myinstants page.");
  }
  return fetchGuarded(audioUrl, { ...fetchOptions, maxBytes: MAX_UPLOAD_BYTES });
}

async function downloadYouTube(videoId: string): Promise<Buffer> {
  const proxy = await startEgressProxy({
    allowedHosts: YOUTUBE_HOSTS,
    maxBytes: MAX_URL_AUDIO_BYTES + YOUTUBE_OVERHEAD_BYTES,
  });
  const dir = await mkdtemp(join(tmpdir(), "sleeper-ytdlp-"));
  try {
    try {
      await run(
        "yt-dlp",
        [
          // Nothing from disk: no config files, plugins or cache (the root fs is read-only anyway).
          ...["--ignore-config", "--no-plugin-dirs", "--no-cache-dir"],
          ...["--use-extractors", "youtube", "--no-playlist", "--js-runtimes", "node"],
          ...["--proxy", proxy.url, "--socket-timeout", "15"],
          ...["--match-filter", `!is_live & duration <= ${MAX_VIDEO_S}`],
          // Plain HTTPS M4A (format 140, nearly always there): one request through the proxy,
          // and a container the sniffer knows.
          ...["-f", "bestaudio[ext=m4a][protocol=https]"],
          ...["--max-filesize", String(MAX_URL_AUDIO_BYTES)],
          ...["--no-progress", "-o", join(dir, "audio.%(ext)s")],
          `https://www.youtube.com/watch?v=${videoId}`,
        ],
        YT_DLP_TIMEOUT_MS,
      );
    } catch (error) {
      throw youTubeError(error, proxy.exceeded());
    }
    // A video that fails --match-filter or --max-filesize is skipped with exit code 0.
    const file = (await readdir(dir)).find(
      (name) => name.startsWith("audio.") && !name.endsWith(".part"),
    );
    if (!file) {
      throw new ImportError(
        "tooLarge",
        `That video is too long (over ${MAX_VIDEO_S / 60} min) or a live stream.`,
      );
    }
    return await readFile(join(dir, file));
  } finally {
    // A refusal here usually means YouTube moved something to a new host: worth a look.
    if (proxy.refused.length > 0) logEvent("import.egress.refused", { targets: proxy.refused });
    await proxy.close();
    await rm(dir, { recursive: true, force: true });
  }
}

function youTubeError(error: unknown, exceeded: boolean): Error {
  if (error instanceof ImportError) {
    return error.reason === "timeout"
      ? new ImportError("timeout", "YouTube took too long. Try again later.")
      : error;
  }
  if (exceeded) return new ImportError("tooLarge", "That video's audio is too large.");
  const message = error instanceof Error ? error.message : String(error);
  if (/confirm you.re not a bot|Sign in to confirm/i.test(message)) {
    return new ImportError(
      "unavailable",
      "YouTube refused the download (it blocks some servers). Upload the file instead.",
    );
  }
  if (
    /video (is )?unavailable|Private video|members-only|age-restricted|confirm your age/i.test(
      message,
    )
  ) {
    return new ImportError("unavailable", "That video isn't available to the bot.");
  }
  if (/Requested format is not available/i.test(message)) {
    return new ImportError("unavailable", "That video has no audio the bot can use.");
  }
  return error instanceof Error ? error : new Error(message);
}
