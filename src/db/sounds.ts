import { and, asc, count, eq, inArray, ne, sql } from "drizzle-orm";
import type { Rarity } from "../core/rarity.js";
import type { Db } from "./client.js";
import { isUuid } from "./ids.js";
import { sounds } from "./schema.js";

// Every function takes the guild ID from the interaction and scopes by it (S3): a sound ID from
// a button's customId is untrusted, so it only ever matches within that guild.

/** One Discord select menu's worth (docs/design.md, "Sound library"). */
export const MAX_SOUNDS_PER_GUILD = 25;

export interface SoundMeta {
  id: string;
  name: string;
  durationMs: number;
  uploadedBy: string;
  createdAt: Date;
  rarity: Rarity;
}

/** Everything but the audio — lists must never load it. */
const meta = {
  id: sounds.id,
  name: sounds.name,
  durationMs: sounds.durationMs,
  uploadedBy: sounds.uploadedBy,
  createdAt: sounds.createdAt,
  rarity: sounds.rarity,
};

export async function listSounds(db: Db, guildId: string): Promise<SoundMeta[]> {
  return db
    .select(meta)
    .from(sounds)
    .where(eq(sounds.guildId, guildId))
    .orderBy(asc(sql`lower(${sounds.name})`));
}

export async function getSound(db: Db, guildId: string, id: string): Promise<SoundMeta | null> {
  if (!isUuid(id)) return null;
  const [row] = await db
    .select(meta)
    .from(sounds)
    .where(and(eq(sounds.guildId, guildId), eq(sounds.id, id)));
  return row ?? null;
}

export interface NewSound {
  guildId: string;
  name: string;
  durationMs: number;
  audio: Buffer;
  uploadedBy: string;
  /** Common when left out. */
  rarity?: Rarity;
}

export type AddSoundResult =
  { ok: true; sound: SoundMeta } | { ok: false; reason: "limit" | "duplicate" };

/** Adds a sound unless the guild is full or the name (ignoring case) is taken. */
export async function addSound(db: Db, input: NewSound): Promise<AddSoundResult> {
  return db.transaction(async (tx) => {
    // Serialises adds per guild, so two concurrent imports can't both pass the count check.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`sounds:${input.guildId}`}))`);
    const [{ total } = { total: 0 }] = await tx
      .select({ total: count() })
      .from(sounds)
      .where(eq(sounds.guildId, input.guildId));
    if (total >= MAX_SOUNDS_PER_GUILD) return { ok: false, reason: "limit" } as const;

    const [row] = await tx.insert(sounds).values(input).onConflictDoNothing().returning(meta);
    return row
      ? ({ ok: true, sound: row } as const)
      : ({ ok: false, reason: "duplicate" } as const);
  });
}

export type UpdateSoundResult =
  { ok: true; sound: SoundMeta } | { ok: false; reason: "gone" | "duplicate" };

/** Renames and/or re-tiers a sound of this guild; names stay unique, ignoring case. */
export async function updateSound(
  db: Db,
  guildId: string,
  id: string,
  changes: { name: string; rarity: Rarity },
): Promise<UpdateSoundResult> {
  if (!isUuid(id)) return { ok: false, reason: "gone" };
  return db.transaction(async (tx) => {
    // Same lock as addSound: a rename can't race an add of the same name.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`sounds:${guildId}`}))`);
    const [taken] = await tx
      .select({ id: sounds.id })
      .from(sounds)
      .where(
        and(
          eq(sounds.guildId, guildId),
          ne(sounds.id, id),
          sql`lower(${sounds.name}) = lower(${changes.name})`,
        ),
      );
    if (taken) return { ok: false, reason: "duplicate" } as const;
    const [row] = await tx
      .update(sounds)
      .set(changes)
      .where(and(eq(sounds.guildId, guildId), eq(sounds.id, id)))
      .returning(meta);
    return row ? ({ ok: true, sound: row } as const) : ({ ok: false, reason: "gone" } as const);
  });
}

/** The audio for a session's sounds, loaded once when it starts. Unknown or foreign IDs are skipped. */
export async function loadAudio(
  db: Db,
  guildId: string,
  ids: readonly string[],
): Promise<Map<string, Buffer>> {
  const valid = ids.filter(isUuid);
  if (valid.length === 0) return new Map();
  const rows = await db
    .select({ id: sounds.id, audio: sounds.audio })
    .from(sounds)
    .where(and(eq(sounds.guildId, guildId), inArray(sounds.id, valid)));
  return new Map(rows.map((row) => [row.id, row.audio]));
}

/** True if a sound was deleted. */
export async function deleteSound(db: Db, guildId: string, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const deleted = await db
    .delete(sounds)
    .where(and(eq(sounds.guildId, guildId), eq(sounds.id, id)))
    .returning({ id: sounds.id });
  return deleted.length > 0;
}
