/** A source of uniform numbers in [0, 1), injected so tests are deterministic. */
export type Random = () => number;

/** Seeded PRNG (mulberry32) for tests and reproducible runs. Not for anything security-related. */
export function seededRandom(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Picks one element uniformly. */
export function pick<T>(items: readonly T[], random: Random): T {
  if (items.length === 0) throw new Error("pick: empty list");
  return items[Math.floor(random() * items.length)]!;
}
