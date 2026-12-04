import { describe, expect, it } from "vitest";
import { sniffDemuxer } from "./sniff.js";

const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string" ? [...part].map((char) => char.charCodeAt(0)) : part,
    ),
  );

describe("sniffDemuxer", () => {
  it.each([
    ["Ogg", bytes("OggS", [0, 2]), "ogg"],
    ["FLAC", bytes("fLaC", [0, 0, 0, 34]), "flac"],
    ["WAV", bytes("RIFF", [36, 0, 0, 0], "WAVEfmt "), "wav"],
    ["M4A", bytes([0, 0, 0, 32], "ftypM4A "), "mov"],
    ["MP3 with ID3", bytes("ID3", [4, 0, 0]), "mp3"],
    ["MP3 frame", bytes([0xff, 0xfb, 0x90, 0x64]), "mp3"],
  ] as const)("recognises %s", (_name, input, expected) => {
    expect(sniffDemuxer(input)).toBe(expected);
  });

  it.each([
    ["HLS playlist (S1)", bytes("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n")],
    ["concat list (S1)", bytes("ffconcat version 1.0\nfile '/etc/passwd'\n")],
    ["PNG", bytes([0x89], "PNG\r\n", [0x1a, 0x0a])],
    ["RIFF but not WAVE (AVI)", bytes("RIFF", [0, 0, 0, 0], "AVI LIST")],
    ["empty", bytes()],
    ["too short", bytes("Ogg")],
    ["0xFF without frame sync", bytes([0xff, 0x00])],
    ["frame sync with reserved layer", bytes([0xff, 0xf9])],
  ] as const)("rejects %s", (_name, input) => {
    expect(sniffDemuxer(input)).toBeNull();
  });
});
