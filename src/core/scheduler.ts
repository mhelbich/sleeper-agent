import type { Random } from "./random.js";

// Gaps between sounds: a shifted, truncated exponential (docs/adr/0003).

export interface Interval {
  minMs: number;
  maxMs: number;
}

const MINUTE = 60_000;

/** Bounds for a session's interval, checked on the /activate form. */
export const INTERVAL_LIMITS = { minMs: 1 * MINUTE, maxMs: 6 * 60 * MINUTE } as const;

/** Scale of the exponential as a fraction of the range; tune after playtesting. */
export const SCALE_FRACTION = 1 / 3;

/** Why an interval isn't allowed, or null if it is. Values are minutes, as typed into the form. */
export function intervalError(minMinutes: number, maxMinutes: number): string | null {
  const limitMin = INTERVAL_LIMITS.minMs / MINUTE;
  const limitMax = INTERVAL_LIMITS.maxMs / MINUTE;
  if (!Number.isFinite(minMinutes) || !Number.isFinite(maxMinutes)) {
    return "Min and max must be numbers (minutes).";
  }
  if (minMinutes < limitMin || maxMinutes > limitMax) {
    return `Both must be between ${limitMin} and ${limitMax} minutes.`;
  }
  if (minMinutes > maxMinutes) return "Min can't be larger than max.";
  return null;
}

/**
 * The next gap in ms: `min` plus an exponential extra wait truncated to the range, sampled by
 * inverse CDF. Never below `min`, never at or above `max` (except `min === max`).
 */
export function nextDelay({ minMs, maxMs }: Interval, random: Random): number {
  if (!(minMs >= 0) || !(maxMs >= minMs)) {
    throw new RangeError(`nextDelay: invalid interval ${minMs}–${maxMs}`);
  }
  const range = maxMs - minMs;
  if (range === 0) return minMs;
  const scale = range * SCALE_FRACTION;
  const u = random();
  const extra = -scale * Math.log(1 - u * (1 - Math.exp(-range / scale)));
  // Floating point can land a hair outside [0, range) at the extremes.
  return minMs + Math.min(Math.max(extra, 0), range);
}
