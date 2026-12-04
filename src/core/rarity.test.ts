import { describe, expect, it } from "vitest";
import { seededRandom } from "./random.js";
import { isRarity, pickSound, RARITIES, SHARES, tierShares } from "./rarity.js";
import type { Rarity } from "./rarity.js";

/** Plays `draws` picks and returns each sound's fraction. */
function frequencies(soundIds: string[], rarities: Map<string, Rarity>, draws = 100_000) {
  const random = seededRandom(42);
  const counts = new Map<string, number>();
  for (let i = 0; i < draws; i++) {
    const id = pickSound(soundIds, rarities, random);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return new Map([...counts].map(([id, count]) => [id, count / draws]));
}

describe("tierShares", () => {
  it("gives Common what the other tiers leave", () => {
    const shares = tierShares(new Set(RARITIES));
    expect(shares.get("common")).toBeCloseTo(0.55);
    expect(shares.get("mythic")).toBe(SHARES.mythic);
    expect([...shares.values()].reduce((a, b) => a + b)).toBeCloseTo(1);
  });

  it("hands an unused tier's share to Common", () => {
    const shares = tierShares(new Set<Rarity>(["common", "epic"]));
    expect(shares.get("common")).toBeCloseTo(0.95);
    expect(shares.get("epic")).toBe(0.05);
  });

  it("lets the lowest tier present fill the rest when nothing is Common", () => {
    const shares = tierShares(new Set<Rarity>(["epic", "mythic"]));
    expect(shares.get("epic")).toBeCloseTo(0.99);
    expect(shares.get("mythic")).toBe(SHARES.mythic);
  });

  it("keeps every other tier at its fixed share", () => {
    const shares = tierShares(new Set<Rarity>(["rare", "epic", "legendary"]));
    expect(shares.get("rare")).toBeCloseTo(0.93);
    expect(shares.get("epic")).toBe(SHARES.epic);
    expect(shares.get("legendary")).toBe(SHARES.legendary);
  });

  it("gives a single tier everything", () => {
    expect(tierShares(new Set<Rarity>(["mythic"]))).toEqual(new Map([["mythic", 1]]));
  });
});

describe("pickSound", () => {
  it("plays each tier at its share (100k seeded draws)", () => {
    const rarities = new Map<string, Rarity>(RARITIES.map((tier) => [tier, tier]));
    const seen = frequencies([...RARITIES], rarities);
    for (const [tier, share] of tierShares(new Set(RARITIES))) {
      expect(Math.abs((seen.get(tier) ?? 0) - share)).toBeLessThan(0.005);
    }
  });

  it("plays a normal sound and its epic variant 95/5", () => {
    const seen = frequencies(["boom", "epic-boom"], new Map([["epic-boom", "epic"]]));
    expect(seen.get("epic-boom")).toBeCloseTo(0.05, 2);
  });

  it("splits a tier evenly between its sounds", () => {
    const seen = frequencies(["a", "b"], new Map([["b", "common"]]));
    expect(seen.get("a")).toBeCloseTo(0.5, 2);
  });

  it("only ever plays the session's sounds", () => {
    const random = seededRandom(1);
    for (let i = 0; i < 1000; i++) {
      expect(["x"]).toContain(pickSound(["x"], new Map([["x", "mythic"]]), random));
    }
  });

  it("survives a random number at the very top of the range", () => {
    expect(pickSound(["a", "b"], new Map([["b", "rare"]]), () => 0.9999999999)).toBeDefined();
  });

  it("refuses an empty list", () => {
    expect(() => pickSound([], new Map(), Math.random)).toThrow();
  });
});

describe("helpers", () => {
  it("validates untrusted values", () => {
    expect(isRarity("epic")).toBe(true);
    expect(isRarity("golden")).toBe(false);
    expect(isRarity(undefined)).toBe(false);
  });
});
