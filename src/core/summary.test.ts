import { describe, expect, it } from "vitest";
import { formatDuration, sortCounts, summaryTitle, times } from "./summary.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const sound = (name: string, count: number) => ({ soundId: name.toLowerCase(), name, count });

describe("formatDuration", () => {
  it.each([
    [0, "under a minute"],
    [59_999, "under a minute"],
    [MINUTE, "1m"],
    [45 * MINUTE + 59_000, "45m"],
    [HOUR, "1h"],
    [3 * HOUR + 12 * MINUTE, "3h 12m"],
    [26 * HOUR + 5 * MINUTE, "26h 5m"],
    [-5, "under a minute"],
  ])("%s ms → %s", (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });
});

describe("summaryTitle", () => {
  const listened = 3 * HOUR + 12 * MINUTE;

  it("names nothing when no sound played", () => {
    expect(summaryTitle(listened, [])).toBe("3h 12m of silence occasionally broken by nothing");
    expect(summaryTitle(listened, [sound("Vine Boom", 0)])).toBe(
      "3h 12m of silence occasionally broken by nothing",
    );
  });

  it("matches the video style for one sound", () => {
    expect(summaryTitle(listened, [sound("Vine Boom", 7)])).toBe(
      "3h 12m of silence occasionally broken by Vine Boom",
    );
  });

  it("lists several sounds, most played first", () => {
    expect(summaryTitle(listened, [sound("Bruh", 2), sound("Vine Boom", 4)])).toBe(
      "3h 12m of silence occasionally broken by Vine Boom and Bruh",
    );
  });

  it("names three and summarises the rest", () => {
    const counts = [sound("A", 1), sound("B", 5), sound("C", 3), sound("D", 2), sound("E", 1)];
    expect(summaryTitle(listened, counts)).toBe(
      "3h 12m of silence occasionally broken by B, C, D and 2 more",
    );
  });
});

describe("sortCounts", () => {
  it("orders by count, then name, and drops zeros", () => {
    const sorted = sortCounts([sound("b", 2), sound("a", 2), sound("c", 0), sound("d", 9)]);
    expect(sorted.map((entry) => entry.name)).toEqual(["d", "a", "b"]);
  });
});

describe("times", () => {
  it("says 1 time, n times", () => {
    expect(times(1)).toBe("1 time");
    expect(times(0)).toBe("0 times");
    expect(times(7)).toBe("7 times");
  });
});
