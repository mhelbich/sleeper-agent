import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImportError, run } from "./process.js";
import { sniffDemuxer } from "./sniff.js";

// Upload → Ogg Opus ready for Discord (docs/design.md, "Adding sounds"; S1, S4, S5 in docs/security.md).
// ffmpeg only ever runs here, on import; playback sends the stored Ogg Opus as-is.

/** S4: checked against the size Discord reports, before downloading, and again here. */
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** Unless the server picked another length in /settings, up to HARD_MAX_SOUND_MS. */
export const DEFAULT_MAX_SOUND_MS = 10_000;
export const HARD_MAX_SOUND_MS = 15_000;
/**
 * Only this much of the input is ever decoded. Bounds memory (the trailing-silence trim
 * buffers the window to reverse it) and CPU, whatever the file claims about its length.
 * Together with NORMALIZE, which comes first: the buffered window is always 48 kHz stereo,
 * tens of MB, never the input's own rate and channel count (192 kHz 7.1: hundreds of MB).
 */
const MAX_INPUT_WINDOW_S = 60;
const FFMPEG_TIMEOUT_MS = 20_000;
const FFPROBE_TIMEOUT_MS = 10_000;
/** Shorter than this after trimming silence counts as silent. */
const MIN_SOUND_MS = 100;
/**
 * A result this close to the limit was cut to it. The cut happens in the same ffmpeg pass as the
 * silence trim, so the length before it is unknown; a clip that happens to end within this
 * margin of the limit counts as cut too, which is harmless.
 */
const CUT_MARGIN_MS = 100;

/** First in the filter chain: everything after it, `areverse` included, sees 48 kHz stereo. */
const NORMALIZE = ["aresample=48000", "aformat=channel_layouts=stereo"];
/** Below this level counts as silence when trimming the ends. */
const SILENCE_THRESHOLD = "-50dB";
/** EBU R128-style target; true-peak limited so nothing clips (S5). */
const LOUDNORM = "loudnorm=I=-16:TP=-1.5:LRA=11";

export interface ImportOptions {
  /** Where to start in the input, in ms (the form's optional trim). */
  trimStartMs?: number;
  /** Where to stop in the input, in ms. */
  trimEndMs?: number;
  maxDurationMs?: number;
  /** Largest input accepted; uploads use MAX_UPLOAD_BYTES, URL imports allow more. */
  maxInputBytes?: number;
}

export interface ImportedSound {
  /** Ogg Opus, 48 kHz stereo. */
  audio: Buffer;
  durationMs: number;
  /** Longer than the limit after trimming silence, so the end was cut off. */
  cut: boolean;
}

export async function importSound(
  input: Buffer,
  options: ImportOptions = {},
): Promise<ImportedSound> {
  if (input.length === 0) throw new ImportError("unreadable", "The file is empty.");
  const maxInputBytes = options.maxInputBytes ?? MAX_UPLOAD_BYTES;
  if (input.length > maxInputBytes) {
    throw new ImportError("tooLarge", `The file is larger than ${maxInputBytes / 1024 / 1024} MB.`);
  }
  const demuxer = sniffDemuxer(input);
  if (!demuxer) {
    throw new ImportError(
      "unsupported",
      "That isn't a supported audio file (Ogg/Opus, MP3, M4A/AAC, WAV or FLAC).",
    );
  }
  const window = inputWindow(options);
  const maxDurationMs = Math.min(options.maxDurationMs ?? DEFAULT_MAX_SOUND_MS, HARD_MAX_SOUND_MS);

  const dir = await mkdtemp(join(tmpdir(), "sleeper-import-"));
  try {
    const inPath = join(dir, "input");
    const outPath = join(dir, "output.ogg");
    await writeFile(inPath, input);

    // S1: only local files, and the container we sniffed — never auto-detected.
    const source = ["-protocol_whitelist", "file", "-f", demuxer];

    await requireAudioStream([...source, "-i", inPath]);

    const trimEnds = [
      `silenceremove=start_periods=1:start_threshold=${SILENCE_THRESHOLD}:start_silence=0.02`,
      "areverse",
      `silenceremove=start_periods=1:start_threshold=${SILENCE_THRESHOLD}:start_silence=0.02`,
      "areverse",
    ];
    const filters = [
      ...NORMALIZE,
      ...trimEnds,
      `atrim=end=${maxDurationMs / 1000}`,
      "asetpts=PTS-STARTPTS",
      LOUDNORM,
    ];
    try {
      await run(
        "ffmpeg",
        [
          ...["-hide_banner", "-nostdin", "-v", "error"],
          ...source,
          ...["-ss", String(window.startS), "-t", String(window.lengthS)],
          ...["-i", inPath],
          ...["-map", "0:a:0", "-vn", "-sn", "-dn"],
          ...["-af", filters.join(",")],
          ...["-ac", "2", "-ar", "48000", "-c:a", "libopus", "-b:a", "64k"],
          ...["-f", "ogg", outPath],
        ],
        FFMPEG_TIMEOUT_MS,
      );
    } catch (error) {
      if (error instanceof ImportError) throw error;
      throw new ImportError("unreadable", "The file couldn't be decoded.");
    }

    const durationMs = await probeDurationMs(outPath);
    if (durationMs === null || durationMs < MIN_SOUND_MS) {
      throw new ImportError("silent", "There's no sound in that file (or in the chosen range).");
    }
    const cut = durationMs >= maxDurationMs - CUT_MARGIN_MS;
    return { audio: await readFile(outPath), durationMs, cut };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function inputWindow({ trimStartMs = 0, trimEndMs }: ImportOptions) {
  if (!Number.isFinite(trimStartMs) || trimStartMs < 0) {
    throw new ImportError("unsupported", "The start must be 0 or later.");
  }
  if (trimEndMs !== undefined && (!Number.isFinite(trimEndMs) || trimEndMs <= trimStartMs)) {
    throw new ImportError("unsupported", "The end must come after the start.");
  }
  const startS = trimStartMs / 1000;
  const endS = trimEndMs === undefined ? Infinity : trimEndMs / 1000;
  return { startS, lengthS: Math.min(endS - startS, MAX_INPUT_WINDOW_S) };
}

async function requireAudioStream(input: string[]): Promise<void> {
  let stdout: Buffer;
  try {
    ({ stdout } = await run(
      "ffprobe",
      ["-v", "error", "-show_entries", "stream=codec_type", "-of", "json", ...input],
      FFPROBE_TIMEOUT_MS,
    ));
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError("unreadable", "The file couldn't be read as audio.");
  }
  const parsed = JSON.parse(stdout.toString()) as { streams?: { codec_type?: string }[] };
  if (!parsed.streams?.some((stream) => stream.codec_type === "audio")) {
    throw new ImportError("unreadable", "The file has no audio in it.");
  }
}

/** Null when there's nothing to measure: an all-silent input leaves an empty or missing file. */
async function probeDurationMs(path: string): Promise<number | null> {
  try {
    const { stdout } = await run(
      "ffprobe",
      [
        ...["-v", "error", "-protocol_whitelist", "file", "-f", "ogg"],
        ...["-show_entries", "format=duration", "-of", "csv=p=0", "-i", path],
      ],
      FFPROBE_TIMEOUT_MS,
    );
    const seconds = Number.parseFloat(stdout.toString().trim());
    return Number.isFinite(seconds) ? Math.round(seconds * 1000) : null;
  } catch {
    return null;
  }
}
