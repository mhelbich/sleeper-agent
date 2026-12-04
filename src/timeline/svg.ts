import type { TimelineModel } from "../core/timeline.js";
import { formatDuration } from "../core/summary.js";
import { RARITY_COLORS } from "../discord/rarity.js";

// The summary's timeline as an SVG string (docs/adr/0007), rasterised by png.ts. Pure, but not
// in the core: colours and fonts are presentation choices of the Discord layer.
//
// Drawn at about 2× the size Discord shows it at full width, so it stays sharp. Not wider: in a
// narrow chat Discord shrinks it a lot, and the text has to stay large relative to the image.
// Fixed dark background: Discord shows the PNG as it is in the light theme too.

const WIDTH = 1000;
const PAD_X = 28;
/** Right margin past the axis end: room for half of the last tick's label ("2h 30m"). */
const PAD_RIGHT = 56;
const LABEL_W = 280;
const LANE_H = 52;
const TOP = 28;
const AXIS_H = 64;
const LABEL_SIZE = 30;
const TICK_SIZE = 26;
const DOT_R = 10;
const HALO_R = 20;

const BACKGROUND = "#232428";
const LANE_LINE = "#3a3c42";
const AXIS = "#4e5058";
const LABEL = "#dbdee1";
const TICK_LABEL = "#949ba4";
const GAP_FILL = "#2b2d31";

/** Inter for text; Noto Emoji (monochrome) as the fallback for emoji in sound names. */
const FONTS = "Inter, Noto Emoji";

const MINUTE = 60_000;
/** Tick steps in minutes, smallest first. */
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440];
const MAX_TICKS = 6;

/** The smallest "round" step that keeps the axis at MAX_TICKS intervals or fewer. */
export function tickStep(durationMs: number): number {
  const step = STEPS.find((minutes) => durationMs / (minutes * MINUTE) <= MAX_TICKS);
  return (step ?? STEPS.at(-1)!) * MINUTE;
}

/**
 * "0m", "45m", "1h 30m": like the summary's title. Not "1:30", which reads as minutes and
 * seconds as easily as hours and minutes.
 */
export function tickLabel(ms: number): string {
  return ms < MINUTE ? "0m" : formatDuration(ms);
}

/**
 * Sound names are user text. Escapes XML, and drops control characters, which XML 1.0 forbids
 * even escaped: one would make the whole image fail to parse.
 */
export function escapeXml(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
  );
}

const hex = (color: number) => `#${color.toString(16).padStart(6, "0")}`;
const px = (n: number) => Math.round(n * 10) / 10;

export function timelineSvg(model: TimelineModel): string {
  const lanesH = model.lanes.length * LANE_H;
  const height = TOP + lanesH + AXIS_H;
  const x0 = PAD_X + LABEL_W;
  const x1 = WIDTH - PAD_RIGHT;
  const x = (ms: number) => px(x0 + (ms / model.durationMs) * (x1 - x0));
  const laneY = (i: number) => TOP + i * LANE_H + LANE_H / 2;
  const labelEnd = PAD_X + LABEL_W - 24;

  const parts: string[] = [`<rect width="${WIDTH}" height="${height}" fill="${BACKGROUND}"/>`];

  for (const gap of model.gaps) {
    parts.push(
      `<rect x="${x(gap.fromMs)}" y="${TOP - 8}" width="${px(x(gap.toMs) - x(gap.fromMs))}" height="${lanesH + 16}" fill="url(#gap)"/>`,
    );
  }

  model.lanes.forEach((lane, i) => {
    const y = laneY(i);
    parts.push(
      `<line x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" stroke="${LANE_LINE}" stroke-width="2"/>`,
      // Long names are clipped to the label column and faded out: no text measuring needed.
      `<text x="${PAD_X}" y="${y + LABEL_SIZE * 0.35}" clip-path="url(#labels)" font-family="${FONTS}" font-size="${LABEL_SIZE}" font-weight="500" fill="${LABEL}">${escapeXml(lane.name)}</text>`,
    );
  });
  parts.push(`<rect x="${labelEnd - 40}" y="0" width="40" height="${height}" fill="url(#fade)"/>`);

  model.lanes.forEach((lane, i) => {
    const y = laneY(i);
    for (const play of lane.plays) {
      const color = hex(RARITY_COLORS[play.rarity]);
      const cx = x(play.atMs);
      // Anything above Common gets a halo, so a rare drop stands out.
      if (play.rarity !== "common") {
        parts.push(`<circle cx="${cx}" cy="${y}" r="${HALO_R}" fill="${color}" opacity="0.25"/>`);
      }
      parts.push(
        `<circle cx="${cx}" cy="${y}" r="${DOT_R}" fill="${color}" stroke="${BACKGROUND}" stroke-width="2"/>`,
      );
    }
  });

  const axisY = TOP + lanesH + 10;
  parts.push(
    `<line x1="${x0}" y1="${axisY}" x2="${x1}" y2="${axisY}" stroke="${AXIS}" stroke-width="2"/>`,
  );
  const step = tickStep(model.durationMs);
  for (let t = 0; t <= model.durationMs; t += step) {
    parts.push(
      `<line x1="${x(t)}" y1="${axisY}" x2="${x(t)}" y2="${axisY + 10}" stroke="${AXIS}" stroke-width="2"/>`,
      `<text x="${x(t)}" y="${axisY + 14 + TICK_SIZE}" text-anchor="middle" font-family="${FONTS}" font-size="${TICK_SIZE}" fill="${TICK_LABEL}">${tickLabel(t)}</text>`,
    );
  }

  const defs = [
    `<clipPath id="labels"><rect width="${labelEnd}" height="${height}"/></clipPath>`,
    `<linearGradient id="fade" x1="0" x2="1"><stop offset="0" stop-color="${BACKGROUND}" stop-opacity="0"/><stop offset="1" stop-color="${BACKGROUND}"/></linearGradient>`,
    `<pattern id="gap" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="12" height="12" fill="${GAP_FILL}"/><line x1="0" y1="0" x2="0" y2="12" stroke="${LANE_LINE}" stroke-width="5"/></pattern>`,
  ];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}"><defs>${defs.join("")}</defs>${parts.join("")}</svg>`;
}
