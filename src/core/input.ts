import { intervalError } from "./scheduler.js";
import type { Interval } from "./scheduler.js";

// Parsing what people type into the forms. Returns a value or a user-facing error string.

export const MAX_NAME_LENGTH = 32;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const fail = (error: string): Parsed<never> => ({ ok: false, error });

/** Trims, collapses whitespace, strips control characters; 1–32 characters. */
export function parseSoundName(raw: string): Parsed<string> {
  const name = raw
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (name.length === 0) return fail("The name can't be empty.");
  if (name.length > MAX_NAME_LENGTH) {
    return fail(`The name can be at most ${MAX_NAME_LENGTH} characters.`);
  }
  return ok(name);
}

/**
 * Seconds as typed ("1.5", "2", "0:03.5" for m:ss) → ms. Empty → undefined (field left blank).
 */
export function parseSeconds(raw: string, field: string): Parsed<number | undefined> {
  const text = raw.trim().replace(",", ".");
  if (text === "") return ok(undefined);
  const match = /^(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(text);
  if (!match) return fail(`${field}: use seconds like 1.5, or m:ss like 0:03.`);
  const minutes = match[1] === undefined ? 0 : Number(match[1]);
  const seconds = Number(match[2]);
  if (match[1] !== undefined && seconds >= 60) return fail(`${field}: seconds must be below 60.`);
  return ok(Math.round((minutes * 60 + seconds) * 1000));
}

/** Minutes as typed ("5", "2.5") → a number of minutes. */
export function parseMinutes(raw: string, field: string): Parsed<number> {
  const text = raw.trim().replace(",", ".");
  if (!/^\d+(?:\.\d+)?$/.test(text)) return fail(`${field}: enter a number of minutes.`);
  return ok(Number(text));
}

/** The session form's two gap fields (minutes) → a checked interval in ms. */
export function parseInterval(minRaw: string, maxRaw: string): Parsed<Interval> {
  const min = parseMinutes(minRaw, "Shortest gap");
  if (!min.ok) return min;
  const max = parseMinutes(maxRaw, "Longest gap");
  if (!max.ok) return max;
  const invalid = intervalError(min.value, max.value);
  if (invalid) return fail(invalid);
  return ok({ minMs: min.value * 60_000, maxMs: max.value * 60_000 });
}

/** Where a sound can be imported from by link (docs/adr/0005). */
export type SoundSource =
  { kind: "youtube"; videoId: string; startMs?: number } | { kind: "myinstants"; slug: string };

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const MYINSTANTS_SLUG = /^[A-Za-z0-9_-]{1,120}$/;
const UNSUPPORTED_LINK = "Only YouTube and myinstants.com links work.";

/**
 * A pasted link → which site and which video or sound. Only the ID survives: the bot builds the
 * URL it fetches itself, so nothing else from the link (host, path, query) reaches a request.
 */
export function parseSoundUrl(raw: string): Parsed<SoundSource> {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return fail("That isn't a link.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return fail(UNSUPPORTED_LINK);
  if (url.username || url.password || url.port) return fail(UNSUPPORTED_LINK);
  const host = url.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  const path = url.pathname.split("/").filter(Boolean);

  if (host === "myinstants.com") {
    // /instant/<slug>/ or /<language>/instant/<slug>/
    const at = path.indexOf("instant");
    const slug = at >= 0 && at <= 1 ? path[at + 1] : undefined;
    if (!slug || !MYINSTANTS_SLUG.test(slug)) {
      return fail("That isn't a myinstants sound page (…/instant/<name>/).");
    }
    return ok({ kind: "myinstants", slug });
  }

  let videoId: string | undefined;
  if (host === "youtu.be") videoId = path[0];
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    if (path[0] === "watch") videoId = url.searchParams.get("v") ?? undefined;
    else if (["shorts", "embed", "live", "v"].includes(path[0] ?? "")) videoId = path[1];
  } else {
    return fail(UNSUPPORTED_LINK);
  }
  if (!videoId || !YOUTUBE_ID.test(videoId)) return fail("That isn't a link to a YouTube video.");
  const startMs = parseYouTubeTime(url.searchParams.get("t") ?? url.searchParams.get("start"));
  return ok({ kind: "youtube", videoId, ...(startMs !== undefined && { startMs }) });
}

/** YouTube's `t=` ("90", "90s", "1m30s", "1h2m3s") → ms; anything else is ignored. */
function parseYouTubeTime(value: string | null): number | undefined {
  if (!value) return undefined;
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(value);
  if (!match || value === "") return undefined;
  const [, h = "0", m = "0", s = "0"] = match;
  const seconds = Number(h) * 3600 + Number(m) * 60 + Number(s);
  return seconds > 0 ? seconds * 1000 : undefined;
}
