import { describe, expect, it } from "vitest";
import type { TimelineModel } from "../core/timeline.js";
import { escapeXml, tickLabel, tickStep, timelineSvg } from "./svg.js";

const MINUTE = 60_000;

describe("tickStep", () => {
  it.each([
    [1, 1],
    [6, 1],
    [7, 2],
    [25, 5],
    [45, 10],
    [160, 30],
    [6 * 60, 60],
    [30 * 60, 360],
    [400 * 60, 1440],
  ])("%i min → every %i min", (minutes, step) => {
    expect(tickStep(minutes * MINUTE)).toBe(step * MINUTE);
  });
});

describe("tickLabel", () => {
  it.each([
    [0, "0m"],
    [5, "5m"],
    [60, "1h"],
    [90, "1h 30m"],
    [26 * 60, "26h"],
  ])("%i min → %s", (minutes, label) => {
    expect(tickLabel(minutes * MINUTE)).toBe(label);
  });
});

describe("escapeXml", () => {
  it("escapes markup and drops control characters", () => {
    expect(escapeXml(`<b>"Tom" & Jerry</b>\u0000\u001b💀`)).toBe(
      "&lt;b&gt;&quot;Tom&quot; &amp; Jerry&lt;/b&gt;💀",
    );
  });
});

describe("timelineSvg", () => {
  const model: TimelineModel = {
    durationMs: 30 * MINUTE,
    lanes: [
      {
        name: "Vine Boom",
        plays: [
          { atMs: 5 * MINUTE, rarity: "common" },
          { atMs: 20 * MINUTE, rarity: "common" },
        ],
      },
      { name: "</text><script>", plays: [{ atMs: 12 * MINUTE, rarity: "mythic" }] },
    ],
    gaps: [{ fromMs: 8 * MINUTE, toMs: 10 * MINUTE }],
  };
  const svg = timelineSvg(model);

  it("escapes sound names", () => {
    expect(svg).toContain("&lt;/text&gt;&lt;script&gt;");
    expect(svg).not.toContain("<script>");
  });

  it("draws a dot per play, with a halo above Common", () => {
    expect(svg.match(/r="10"/g)).toHaveLength(3);
    expect(svg.match(/r="20"/g)).toHaveLength(1);
    expect(svg).toContain('fill="#e6342a"');
  });

  it("draws a band per gap and ticks from 0m to the end", () => {
    expect(svg.match(/fill="url\(#gap\)"/g)).toHaveLength(1);
    expect(svg).toContain(">0m<");
    expect(svg).toContain(">30m<");
  });
});
