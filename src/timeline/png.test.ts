import { describe, expect, it } from "vitest";
import type { TimelineModel } from "../core/timeline.js";
import { timelinePng } from "./png.js";

// Runs the real wasm renderer with the bundled fonts (no ffmpeg involved, so a unit test).

const MINUTE = 60_000;

/** Width and height from a PNG's IHDR chunk. */
function size(png: Buffer) {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

describe("timelinePng", () => {
  it("renders a PNG 1000 px wide that grows with the lanes", async () => {
    const lane = (name: string) => ({
      name,
      plays: [{ atMs: 5 * MINUTE, rarity: "common" as const }],
    });
    const model = (lanes: number): TimelineModel => ({
      durationMs: 30 * MINUTE,
      lanes: Array.from({ length: lanes }, (_, i) => lane(`bruh 💀 ${i}`)),
      gaps: [],
    });

    const one = await timelinePng(model(1));
    const five = await timelinePng(model(5));
    expect(one.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(size(one).width).toBe(1000);
    expect(size(five).height).toBeGreaterThan(size(one).height);
  });
});
