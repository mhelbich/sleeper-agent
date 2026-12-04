import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_MAX_SOUND_MS,
  HARD_MAX_SOUND_MS,
  importSound,
  MAX_UPLOAD_BYTES,
} from "./import.js";
import type { ImportedSound } from "./import.js";
import { ImportError, run } from "./process.js";

// Integration: needs the image's ffmpeg. Runs in the Dockerfile's `test` stage
// (`pnpm test:integration`), never against whatever ffmpeg a host happens to have.
// Fixtures are generated here with ffmpeg, so no binary files live in the repo.

let dir: string;

/** Renders an lavfi source to a file in `format` and returns its bytes. */
async function fixture(name: string, source: string, encode: string[]): Promise<Buffer> {
  const path = join(dir, name);
  await run(
    "ffmpeg",
    ["-hide_banner", "-v", "error", "-f", "lavfi", "-i", source, ...encode, "-y", path],
    30_000,
  );
  return readFile(path);
}

/** Integrated loudness (LUFS) and true peak (dBTP) of an Ogg Opus buffer. */
async function loudness(audio: Buffer): Promise<{ integrated: number; truePeak: number }> {
  const path = join(dir, `measure-${Math.random()}.ogg`);
  await writeFile(path, audio);
  const { stderr } = await run(
    "ffmpeg",
    [
      ...["-hide_banner", "-nostats", "-f", "ogg", "-i", path],
      ...["-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"],
    ],
    30_000,
  );
  const integrated = Number(/I:\s+(-?[\d.]+) LUFS/.exec(stderr)?.[1]);
  const truePeak = Number(/Peak:\s+(-?[\d.]+) dBFS/.exec(stderr.split("True peak:")[1] ?? "")?.[1]);
  return { integrated, truePeak };
}

async function streamInfo(audio: Buffer) {
  const path = join(dir, `probe-${Math.random()}.ogg`);
  await writeFile(path, audio);
  const { stdout } = await run(
    "ffprobe",
    [
      ...["-v", "error", "-f", "ogg", "-show_entries", "stream=codec_name,sample_rate,channels"],
      ...["-of", "json", "-i", path],
    ],
    10_000,
  );
  return (JSON.parse(stdout.toString()) as { streams: Record<string, unknown>[] }).streams;
}

async function expectImportError(promise: Promise<unknown>, reason: ImportError["reason"]) {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ImportError);
  expect((error as ImportError).reason).toBe(reason);
}

const TONE = (seconds: number, volume = 0.5) =>
  `aevalsrc=${volume}*sin(2*PI*440*t):s=48000:d=${seconds}`;
const WAV = ["-c:a", "pcm_s16le", "-f", "wav"];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "sleeper-import-test-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("importSound", () => {
  it("produces 48 kHz stereo Ogg Opus", async () => {
    const { audio } = await importSound(await fixture("tone.wav", TONE(1), WAV));
    expect(audio.subarray(0, 4).toString("ascii")).toBe("OggS");
    expect(await streamInfo(audio)).toEqual([
      { codec_name: "opus", sample_rate: "48000", channels: 2 },
    ]);
  });

  it("brings high-rate multichannel input down to 48 kHz stereo before trimming", async () => {
    // 192 kHz 5.1 FLAC: tone, then silence the trailing trim has to buffer and drop.
    const wide = await fixture(
      "wide.flac",
      "aevalsrc=if(lt(t\\,1)\\,0.5*sin(2*PI*440*t)\\,0)|0|0|0|0|0:s=192000:d=5",
      ["-c:a", "flac", "-f", "flac"],
    );
    const { audio, durationMs } = await importSound(wide);
    expect(await streamInfo(audio)).toEqual([
      { codec_name: "opus", sample_rate: "48000", channels: 2 },
    ]);
    expect(durationMs).toBeGreaterThan(850);
    expect(durationMs).toBeLessThan(1_200);
  });

  it("trims leading and trailing silence", async () => {
    // 2 s silence, 1 s tone, 1.5 s silence.
    const padded = await fixture(
      "padded.wav",
      "aevalsrc=if(between(t\\,2\\,3)\\,0.5*sin(2*PI*440*t)\\,0):s=48000:d=4.5",
      WAV,
    );
    const { durationMs } = await importSound(padded);
    expect(durationMs).toBeGreaterThan(850);
    expect(durationMs).toBeLessThan(1_200);
  });

  it("cuts to the maximum length", async () => {
    const long = await fixture("long.mp3", TONE(20), ["-c:a", "libmp3lame", "-f", "mp3"]);
    const { durationMs, cut } = await importSound(long);
    expect(cut).toBe(true);
    expect(durationMs).toBeGreaterThan(DEFAULT_MAX_SOUND_MS - 200);
    expect(durationMs).toBeLessThanOrEqual(DEFAULT_MAX_SOUND_MS + 100);
  });

  it("cuts to the server's length, never beyond the hard limit", async () => {
    const long = await fixture("long.mp3", TONE(20), ["-c:a", "libmp3lame", "-f", "mp3"]);
    const short = await importSound(long, { maxDurationMs: 3_000 });
    expect(short.durationMs).toBeGreaterThan(2_800);
    expect(short.durationMs).toBeLessThanOrEqual(3_100);
    expect(short.cut).toBe(true);
    const capped = await importSound(long, { maxDurationMs: 60_000 });
    expect(capped.durationMs).toBeGreaterThan(HARD_MAX_SOUND_MS - 200);
    expect(capped.durationMs).toBeLessThanOrEqual(HARD_MAX_SOUND_MS + 100);
  });

  it("applies the optional start/end trim", async () => {
    const six = await fixture("six.flac", TONE(6), ["-c:a", "flac", "-f", "flac"]);
    const { durationMs, cut } = await importSound(six, { trimStartMs: 1_000, trimEndMs: 3_000 });
    expect(durationMs).toBeGreaterThan(1_850);
    expect(durationMs).toBeLessThan(2_150);
    expect(cut).toBe(false);
  });

  it("normalises loudness and limits the true peak (S5)", async () => {
    const quiet = await fixture("quiet.wav", TONE(4, 0.01), WAV);
    const loud = await fixture(
      "loud.wav",
      "aevalsrc=if(gt(sin(2*PI*220*t)\\,0)\\,1\\,-1):s=48000:d=4",
      WAV,
    );
    const quietOut = await loudness((await importSound(quiet)).audio);
    const loudOut = await loudness((await importSound(loud)).audio);
    // Tight on purpose: the image pins the ffmpeg build, so these can't drift with a host's ffmpeg.
    // Measured with ffmpeg 8.1.3: both land on -16.0 LUFS. Target -16, true-peak limit -1.5 dBTP.
    expect(quietOut.integrated).toBeCloseTo(-16, 0);
    expect(loudOut.integrated).toBeCloseTo(-16, 0);
    expect(quietOut.truePeak).toBeLessThanOrEqual(-1.5);
    expect(loudOut.truePeak).toBeLessThanOrEqual(-1.5);
  });

  it.each([
    ["M4A/AAC", "aac.m4a", ["-c:a", "aac", "-f", "mp4"]],
    ["Ogg Opus", "in.ogg", ["-c:a", "libopus", "-f", "ogg"]],
    ["Ogg Vorbis", "in.oga", ["-c:a", "libvorbis", "-f", "ogg"]],
  ])("accepts %s", async (_name, file, encode) => {
    const result: ImportedSound = await importSound(await fixture(file, TONE(1.5), encode));
    expect(result.durationMs).toBeGreaterThan(1_300);
  });

  it("rejects a file that is all silence", async () => {
    const silence = await fixture("silence.wav", "anullsrc=r=48000:cl=stereo:d=3", WAV);
    await expectImportError(importSound(silence), "silent");
  });

  it.each([
    ["an HLS playlist pointing at a local file (S1)", "#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n"],
    ["a concat list (S1)", "ffconcat version 1.0\nfile '/etc/passwd'\n"],
    ["a PNG renamed to .mp3", "\x89PNG\r\n\x1a\nIHDR"],
  ])("refuses %s before ffmpeg sees it", async (_name, content) => {
    await expectImportError(importSound(Buffer.from(content, "binary")), "unsupported");
  });

  it("reports a corrupt file as unreadable", async () => {
    const corrupt = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(4_000, 0x5a)]);
    await expectImportError(importSound(corrupt), "unreadable");
  });

  it("refuses empty and oversized input", async () => {
    await expectImportError(importSound(Buffer.alloc(0)), "unreadable");
    const huge = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(MAX_UPLOAD_BYTES)]);
    await expectImportError(importSound(huge), "tooLarge");
  });

  it("refuses an invalid trim range", async () => {
    const tone = await fixture("trim-tone.wav", TONE(2), WAV);
    await expectImportError(
      importSound(tone, { trimStartMs: 2_000, trimEndMs: 1_000 }),
      "unsupported",
    );
  });
});
