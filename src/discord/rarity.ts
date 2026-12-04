import type { APIMessageComponentEmoji, Client } from "discord.js";
import { RARITIES, RARITY_NAMES, SHARES } from "../core/rarity.js";
import type { Rarity } from "../core/rarity.js";
import { logEvent } from "../log.js";
import { captureError } from "../sentry.js";

// How tiers look in Discord. The core only knows tier names; icons and colours are chosen here.
//
// Icons are the app's own emojis named `rarity_<tier>` (uploaded per Discord app in the Developer
// Portal, so dev and prod have different IDs: they're looked up by name at boot, never
// configured). A tier without one falls back to a coloured circle.

const CIRCLES: Readonly<Record<Rarity, string>> = {
  common: "⚪",
  uncommon: "🟢",
  rare: "🔵",
  epic: "🟣",
  legendary: "🟠",
  mythic: "🔴",
};

/** Card accent per tier (Common never colours a card; see render.ts). */
export const RARITY_COLORS: Readonly<Record<Rarity, number>> = {
  common: 0x9d9d9d,
  uncommon: 0x1eff00,
  rare: 0x0070dd,
  epic: 0xa335ee,
  legendary: 0xff8000,
  mythic: 0xe6342a,
};

const custom = new Map<Rarity, { id: string; name: string; text: string }>();

/** On ClientReady, before sessions are restored. Missing emojis are fine: circles stand in. */
export async function loadRarityEmojis(client: Client<true>): Promise<void> {
  try {
    const emojis = await client.application.emojis.fetch();
    custom.clear();
    for (const tier of RARITIES) {
      const emoji = emojis.find((candidate) => candidate.name === `rarity_${tier}`);
      if (emoji?.name) custom.set(tier, { id: emoji.id, name: emoji.name, text: emoji.toString() });
    }
    logEvent("rarity.emojis", { found: custom.size, of: RARITIES.length });
  } catch (error) {
    captureError("Loading the rarity emojis failed; using circles instead:", error);
  }
}

/** The tier's icon for message text. */
export function rarityIcon(rarity: Rarity): string {
  return custom.get(rarity)?.text ?? CIRCLES[rarity];
}

/** The tier's icon for a select option. */
export function rarityEmoji(rarity: Rarity): APIMessageComponentEmoji | string {
  const emoji = custom.get(rarity);
  return emoji ? { id: emoji.id, name: emoji.name } : CIRCLES[rarity];
}

/** "🟣 Epic": the icon never stands alone, so the tier reads without telling colours apart. */
export function rarityLabel(rarity: Rarity): string {
  return `${rarityIcon(rarity)} ${RARITY_NAMES[rarity]}`;
}

/** Icons in a list only once something in it is above Common (then Common gets one too). */
export function listIcons(rarities: Iterable<Rarity>): boolean {
  for (const rarity of rarities) if (rarity !== "common") return true;
  return false;
}

/** A tier's share of plays: "12 %", or "the rest" for Common (always the lowest tier present). */
export function rarityShare(rarity: Rarity): string {
  return rarity === "common" ? "the rest" : `${Math.round(SHARES[rarity] * 100)} %`;
}

/**
 * How the tiers split the plays, for the library. The fixed shares hold for the tiers above the
 * lowest one in a session; that one takes the rest (ADR-0006).
 */
export const SHARES_LINE = `Shares of plays: ${RARITIES.filter((tier) => tier !== "common")
  .map((tier) => `${RARITY_NAMES[tier]} ${rarityShare(tier)}`)
  .join(", ")}. The lowest tier in a session gets the rest, split evenly between its sounds.`;
