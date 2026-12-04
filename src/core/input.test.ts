import { describe, expect, it } from "vitest";
import {
  parseInterval,
  parseMinutes,
  parseSeconds,
  parseSoundName,
  parseSoundUrl,
} from "./input.js";

describe("parseSoundName", () => {
  it("normalises whitespace and strips control characters", () => {
    expect(parseSoundName("  Vine \t  Boom\n")).toEqual({ ok: true, value: "Vine Boom" });
    expect(parseSoundName("a\u0000b\u0007c")).toEqual({ ok: true, value: "abc" });
  });

  it("keeps mention-like text as text (S2 is handled by allowedMentions)", () => {
    expect(parseSoundName("@everyone")).toEqual({ ok: true, value: "@everyone" });
  });

  it("rejects empty and too long names", () => {
    expect(parseSoundName("   ").ok).toBe(false);
    expect(parseSoundName("x".repeat(33)).ok).toBe(false);
    expect(parseSoundName("x".repeat(32)).ok).toBe(true);
  });
});

describe("parseSeconds", () => {
  it.each([
    ["", undefined],
    ["  ", undefined],
    ["1.5", 1500],
    ["1,5", 1500],
    ["2", 2000],
    ["0:03", 3000],
    ["1:02.5", 62500],
  ])("%j → %s ms", (raw, expected) => {
    expect(parseSeconds(raw, "Start")).toEqual({ ok: true, value: expected });
  });

  it.each(["abc", "-1", "1:60", "1:2:3", "1e3"])("rejects %j", (raw) => {
    expect(parseSeconds(raw, "Start").ok).toBe(false);
  });
});

describe("parseMinutes", () => {
  it("accepts whole and decimal minutes", () => {
    expect(parseMinutes("5", "Min")).toEqual({ ok: true, value: 5 });
    expect(parseMinutes(" 2,5 ", "Min")).toEqual({ ok: true, value: 2.5 });
  });

  it.each(["", "x", "-3", "1e2"])("rejects %j", (raw) => {
    expect(parseMinutes(raw, "Min").ok).toBe(false);
  });
});

describe("parseInterval", () => {
  it("turns minutes into a checked interval in ms", () => {
    expect(parseInterval("2", "45")).toEqual({
      ok: true,
      value: { minMs: 2 * 60_000, maxMs: 45 * 60_000 },
    });
  });

  it("names the field that isn't a number", () => {
    expect(parseInterval("x", "45")).toEqual({
      ok: false,
      error: "Shortest gap: enter a number of minutes.",
    });
    expect(parseInterval("2", "")).toEqual({
      ok: false,
      error: "Longest gap: enter a number of minutes.",
    });
  });

  it.each([
    ["10", "5"],
    ["0.5", "5"],
    ["5", "361"],
  ])("rejects %s–%s minutes", (min, max) => {
    expect(parseInterval(min, max).ok).toBe(false);
  });
});

describe("parseSoundUrl", () => {
  const youtube = (videoId: string, startMs?: number) => ({
    ok: true,
    value: { kind: "youtube", videoId, ...(startMs !== undefined && { startMs }) },
  });

  it("reduces YouTube links to the video ID", () => {
    const id = "dQw4w9WgXcQ";
    for (const link of [
      `https://www.youtube.com/watch?v=${id}`,
      `https://youtube.com/watch?feature=share&v=${id}&list=PL123`,
      `http://m.youtube.com/watch?v=${id}`,
      `https://music.youtube.com/watch?v=${id}`,
      `https://youtu.be/${id}?si=abc`,
      `https://www.youtube.com/shorts/${id}`,
      `https://www.youtube.com/embed/${id}`,
      `https://www.youtube-nocookie.com/embed/${id}`,
      `youtu.be/${id}`,
      `  www.youtube.com/watch?v=${id}  `,
    ]) {
      expect(parseSoundUrl(link), link).toEqual(youtube(id));
    }
  });

  it("takes YouTube's start time", () => {
    const id = "dQw4w9WgXcQ";
    expect(parseSoundUrl(`https://youtu.be/${id}?t=42`)).toEqual(youtube(id, 42_000));
    expect(parseSoundUrl(`https://youtu.be/${id}?t=1m30s`)).toEqual(youtube(id, 90_000));
    expect(parseSoundUrl(`https://www.youtube.com/watch?v=${id}&t=1h2m3s`)).toEqual(
      youtube(id, 3_723_000),
    );
    expect(parseSoundUrl(`https://youtu.be/${id}?t=nonsense`)).toEqual(youtube(id));
    expect(parseSoundUrl(`https://youtu.be/${id}?t=0`)).toEqual(youtube(id));
  });

  it("reduces myinstants links to the sound's slug", () => {
    const value = { kind: "myinstants", slug: "vine-boom-sound-70972" };
    for (const link of [
      "https://www.myinstants.com/en/instant/vine-boom-sound-70972/",
      "https://www.myinstants.com/instant/vine-boom-sound-70972",
      "myinstants.com/pt/instant/vine-boom-sound-70972/?utm=x",
    ]) {
      expect(parseSoundUrl(link), link).toEqual({ ok: true, value });
    }
  });

  it("refuses other sites, other pages and odd URLs (S9)", () => {
    for (const link of [
      "https://example.com/sound.mp3",
      "https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ",
      "https://evil.example/?u=https://youtu.be/dQw4w9WgXcQ",
      "https://www.youtube.com/watch?v=short",
      "https://www.youtube.com/playlist?list=PL123",
      "https://www.youtube.com/@channel",
      "https://youtu.be/../../etc/passwd",
      "https://www.myinstants.com/en/index/us/",
      "https://www.myinstants.com/media/sounds/x.mp3",
      "https://www.myinstants.com/en/instant/..%2F..%2Fadmin/",
      "https://user:pw@www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ",
      "ftp://youtu.be/dQw4w9WgXcQ",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "http://127.0.0.1/watch?v=dQw4w9WgXcQ",
      "not a link at all",
    ]) {
      expect(parseSoundUrl(link).ok, link).toBe(false);
    }
  });
});
