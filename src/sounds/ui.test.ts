import { ComponentType } from "discord.js";
import type { Client, ContainerBuilder } from "discord.js";
import { describe, expect, it } from "vitest";
import { MAX_NAME_LENGTH } from "../core/input.js";
import { RARITIES } from "../core/rarity.js";
import type { SoundMeta } from "../db/sounds.js";
import { MAX_SOUNDS_PER_GUILD } from "../db/sounds.js";
import { loadRarityEmojis, SHARES_LINE } from "../discord/rarity.js";
import { overview } from "./ui.js";

/** All text a Components V2 message shows (Discord's 4000-character limit, CLAUDE.md rule 7). */
function text(reply: ReturnType<typeof overview>): string {
  const [container] = reply.components as ContainerBuilder[];
  return container!
    .toJSON()
    .components.filter((component) => component.type === ComponentType.TextDisplay)
    .map((component) => component.content)
    .join("");
}

/** The app's custom emojis with the longest names and IDs Discord gives out. */
async function withCustomEmojis(): Promise<void> {
  const emojis = RARITIES.map((tier) => ({
    id: "12345678901234567890",
    name: `rarity_${tier}`,
    toString: () => `<:rarity_${tier}:12345678901234567890>`,
  }));
  await loadRarityEmojis({
    application: { emojis: { fetch: () => Promise.resolve(emojis) } },
  } as unknown as Client<true>);
}

describe("library overview", () => {
  it("states the tiers' shares of plays", () => {
    const sound = {
      id: "s",
      name: "Boom",
      durationMs: 1000,
      rarity: "rare",
      uploadedBy: "1",
      createdAt: new Date(0),
    } as SoundMeta;
    expect(text(overview([sound]))).toContain(
      "Shares of plays: Uncommon 25 %, Rare 12 %, Epic 5 %, Legendary 2 %, Mythic 1 %.",
    );
  });

  it("stays under Discord's 4000 characters at its worst", async () => {
    await withCustomEmojis();
    // Names that escape to twice their length, the longest user IDs, the longest note.
    const name = "_".repeat(MAX_NAME_LENGTH);
    const sounds = Array.from({ length: MAX_SOUNDS_PER_GUILD }, (_, i): SoundMeta => ({
      id: `id-${i}`,
      name,
      durationMs: 15_000,
      rarity: "legendary",
      uploadedBy: "12345678901234567890",
      createdAt: new Date(0),
    }));
    const shown = text(overview(sounds, `Deleted **${"\\_".repeat(MAX_NAME_LENGTH)}**.`));
    expect(shown).toContain(SHARES_LINE);
    expect(shown.length).toBeLessThan(4000);
  });
});
