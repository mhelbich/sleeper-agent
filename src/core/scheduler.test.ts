import { describe, expect, it } from "vitest";
import { seededRandom } from "./random.js";
import { intervalError, nextDelay } from "./scheduler.js";

const MINUTE = 60_000;

describe("nextDelay", () => {
  it("stays within [min, max] for many intervals and draws", () => {
    const random = seededRandom(1);
    const intervals = [
      { minMs: 1 * MINUTE, maxMs: 2 * MINUTE },
      { minMs: 2 * MINUTE, maxMs: 45 * MINUTE },
      { minMs: 0, maxMs: 1 },
      { minMs: 60 * MINUTE, maxMs: 360 * MINUTE },
    ];
    for (const interval of intervals) {
      for (let i = 0; i < 10_000; i++) {
        const delay = nextDelay(interval, random);
        expect(delay).toBeGreaterThanOrEqual(interval.minMs);
        expect(delay).toBeLessThanOrEqual(interval.maxMs);
      }
    }
  });

  it("returns min when min equals max", () => {
    expect(nextDelay({ minMs: 5 * MINUTE, maxMs: 5 * MINUTE }, () => 0.7)).toBe(5 * MINUTE);
  });

  it("maps the ends of the random range to the ends of the interval", () => {
    const interval = { minMs: 2 * MINUTE, maxMs: 45 * MINUTE };
    expect(nextDelay(interval, () => 0)).toBe(2 * MINUTE);
    const nearTop = nextDelay(interval, () => 1 - Number.EPSILON);
    expect(nearTop).toBeLessThanOrEqual(45 * MINUTE);
    expect(nearTop).toBeGreaterThan(44 * MINUTE);
  });

  it("matches the ADR's numbers for 2–45 min (mean ~14 min, median ~11 min)", () => {
    const random = seededRandom(42);
    const interval = { minMs: 2 * MINUTE, maxMs: 45 * MINUTE };
    const samples = Array.from({ length: 50_000 }, () => nextDelay(interval, random) / MINUTE);
    const mean = samples.reduce((sum, x) => sum + x, 0) / samples.length;
    const median = samples.sort((a, b) => a - b)[samples.length / 2]!;
    expect(mean).toBeCloseTo(14.1, 0);
    expect(median).toBeCloseTo(11.2, 0);
  });

  it("has no pile-up at max (unlike clamping)", () => {
    const random = seededRandom(7);
    const interval = { minMs: 0, maxMs: 10 * MINUTE };
    const atMax = Array.from({ length: 20_000 }, () => nextDelay(interval, random)).filter(
      (delay) => delay === interval.maxMs,
    );
    expect(atMax.length).toBe(0);
  });

  it("gives a fixed sequence for a fixed seed", () => {
    const interval = { minMs: MINUTE, maxMs: 10 * MINUTE };
    const a = seededRandom(123);
    const b = seededRandom(123);
    const first = Array.from({ length: 5 }, () => nextDelay(interval, a));
    expect(Array.from({ length: 5 }, () => nextDelay(interval, b))).toEqual(first);
  });

  it("rejects invalid intervals", () => {
    expect(() => nextDelay({ minMs: 10, maxMs: 5 }, Math.random)).toThrow(RangeError);
    expect(() => nextDelay({ minMs: -1, maxMs: 5 }, Math.random)).toThrow(RangeError);
    expect(() => nextDelay({ minMs: Number.NaN, maxMs: 5 }, Math.random)).toThrow(RangeError);
  });
});

describe("intervalError", () => {
  it.each([
    [2, 45, null],
    [1, 360, null],
    [5, 5, null],
    [0, 10, "Both must be between 1 and 360 minutes."],
    [10, 361, "Both must be between 1 and 360 minutes."],
    [30, 10, "Min can't be larger than max."],
    [Number.NaN, 10, "Min and max must be numbers (minutes)."],
  ])("min %s, max %s → %s", (min, max, expected) => {
    expect(intervalError(min, max)).toBe(expected);
  });
});
