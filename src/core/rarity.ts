import { pick } from "./random.js";
import type { Random } from "./random.js";

// Sound rarity (docs/adr/0006). Each tier gets a fixed share of plays, except the session's most
// common tier, which fills the rest; within a tier every sound is equally likely. "Legendary =
// 2 % of plays" then holds whatever else the session plays (unless Legendary is that filler).

/** Ordered from most to least common; the index is the rank. */
export const RARITIES = ["common", "uncommon", "rare", "epic", "legendary", "mythic"] as const;

export type Rarity = (typeof RARITIES)[number];

/** Share of all plays per tier above Common. Tune after playtesting; see tierShares. */
export const SHARES: Readonly<Record<Exclude<Rarity, "common">, number>> = {
  uncommon: 0.25,
  rare: 0.12,
  epic: 0.05,
  legendary: 0.02,
  mythic: 0.01,
};

/** Display names, as people see them in forms and cards. */
export const RARITY_NAMES: Readonly<Record<Rarity, string>> = {
  common: "Common",
  uncommon: "Uncommon",
  rare: "Rare",
  epic: "Epic",
  legendary: "Legendary",
  mythic: "Mythic",
};

export function isRarity(value: unknown): value is Rarity {
  return typeof value === "string" && (RARITIES as readonly string[]).includes(value);
}

/** 0 for Common up to 5 for Mythic. */
export function rarityRank(rarity: Rarity): number {
  return RARITIES.indexOf(rarity);
}

/**
 * Each present tier's chance, summing to 1. Every tier keeps its fixed share, except the lowest
 * present one (usually Common), which fills the rest. All fixed shares add up to 45 %, so the
 * filler always gets at least 55 % (80 % when Uncommon is the filler itself).
 */
export function tierShares(present: ReadonlySet<Rarity>): Map<Rarity, number> {
  const tiers = RARITIES.filter((tier) => present.has(tier));
  const [filler, ...higher] = tiers;
  if (filler === undefined) return new Map();
  const shares = new Map<Rarity, number>();
  let taken = 0;
  for (const tier of higher) {
    // `higher` never contains Common: it's the lowest tier, so it can only be the filler.
    const share = SHARES[tier as Exclude<Rarity, "common">];
    shares.set(tier, share);
    taken += share;
  }
  shares.set(filler, 1 - taken);
  return shares;
}

/** Picks a tier by its share, then a sound in it uniformly. Unknown sounds count as Common. */
export function pickSound(
  soundIds: readonly string[],
  rarities: ReadonlyMap<string, Rarity>,
  random: Random,
): string {
  if (soundIds.length === 0) throw new Error("pickSound: no sounds");
  const byTier = new Map<Rarity, string[]>();
  for (const id of soundIds) {
    const tier = rarities.get(id) ?? "common";
    byTier.set(tier, [...(byTier.get(tier) ?? []), id]);
  }
  const shares = tierShares(new Set(byTier.keys()));
  let u = random();
  let chosen: Rarity | null = null;
  for (const tier of RARITIES) {
    const share = shares.get(tier);
    if (share === undefined) continue;
    chosen = tier;
    if (u < share) break;
    u -= share;
  }
  // Floating point can leave `u` a hair above the last share: `chosen` is then the last tier.
  return pick(byTier.get(chosen!)!, random);
}
