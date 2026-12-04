import { eq } from "drizzle-orm";
import { DEFAULT_MAX_SOUND_MS } from "../audio/import.js";
import type { Db } from "./client.js";
import { guildSettings } from "./schema.js";

export interface GuildSettings {
  managerRoleId: string | null;
  /** Longest sound an import keeps. */
  maxSoundMs: number;
}

/** What /settings changes; a field left out stays as it is, null clears it. */
export interface GuildSettingsPatch {
  managerRoleId?: string | null;
  maxSoundMs?: number | null;
}

export async function getGuildSettings(db: Db, guildId: string): Promise<GuildSettings> {
  const [row] = await db
    .select({ managerRoleId: guildSettings.managerRoleId, maxSoundMs: guildSettings.maxSoundMs })
    .from(guildSettings)
    .where(eq(guildSettings.guildId, guildId));
  return {
    managerRoleId: row?.managerRoleId ?? null,
    maxSoundMs: row?.maxSoundMs ?? DEFAULT_MAX_SOUND_MS,
  };
}

export async function updateGuildSettings(
  db: Db,
  guildId: string,
  patch: GuildSettingsPatch,
): Promise<void> {
  await db
    .insert(guildSettings)
    .values({ guildId, ...patch })
    .onConflictDoUpdate({
      target: guildSettings.guildId,
      set: { ...patch, updatedAt: new Date() },
    });
}
