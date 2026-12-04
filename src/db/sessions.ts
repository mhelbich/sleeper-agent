import { and, desc, eq, ne } from "drizzle-orm";
import type { SessionSettings, SessionState } from "../core/session.js";
import type { Db } from "./client.js";
import { isUuid } from "./ids.js";
import { guildSettings, sessions, sounds } from "./schema.js";

type Row = typeof sessions.$inferSelect;
type Insert = typeof sessions.$inferInsert;

function toRow(state: SessionState, now: number): Omit<Insert, "id"> {
  return {
    guildId: state.guildId,
    channelId: state.channelId,
    messageChannelId: state.messageChannelId,
    messageId: state.messageId,
    status: state.status,
    settings: state.settings,
    startedAt: new Date(state.startedAt),
    listenedMs: state.listenedMs,
    resumedAt: state.resumedAt === null ? null : new Date(state.resumedAt),
    plays: state.plays,
    log: state.log,
    endReason: state.endReason,
    updatedAt: new Date(now),
  };
}

function toState(row: Row): SessionState {
  return {
    guildId: row.guildId,
    channelId: row.channelId,
    messageChannelId: row.messageChannelId,
    messageId: row.messageId,
    settings: row.settings,
    status: row.status,
    startedAt: row.startedAt.getTime(),
    listenedMs: row.listenedMs,
    resumedAt: row.resumedAt?.getTime() ?? null,
    plays: row.plays,
    log: row.log,
    endReason: row.endReason,
  };
}

/** Inserts a new session; null if the guild already has an open one (one per guild). */
export async function createSession(
  db: Db,
  state: SessionState,
  now: number,
): Promise<string | null> {
  const [row] = await db
    .insert(sessions)
    .values(toRow(state, now))
    .onConflictDoNothing()
    .returning({ id: sessions.id });
  return row?.id ?? null;
}

export async function saveSession(
  db: Db,
  id: string,
  state: SessionState,
  now: number,
): Promise<void> {
  await db.update(sessions).set(toRow(state, now)).where(eq(sessions.id, id));
}

export interface StoredSession {
  id: string;
  state: SessionState;
  /** The last write, for crash recovery (the core's `lastSeenAt`). */
  lastSeenAt: number;
}

/** Sessions not yet ended: what boot restores. */
export async function openSessions(db: Db): Promise<StoredSession[]> {
  const rows = await db.select().from(sessions).where(ne(sessions.status, "ended"));
  return rows.map((row) => ({
    id: row.id,
    state: toState(row),
    lastSeenAt: row.updatedAt.getTime(),
  }));
}

export async function openSessionForGuild(db: Db, guildId: string): Promise<StoredSession | null> {
  const [row] = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.guildId, guildId), ne(sessions.status, "ended")));
  return row ? { id: row.id, state: toState(row), lastSeenAt: row.updatedAt.getTime() } : null;
}

/**
 * The guild's most recent session settings, for prefilling /activate. Sounds deleted since are
 * dropped; null if there was no session or none of its sounds remain.
 */
export async function lastSettings(db: Db, guildId: string): Promise<SessionSettings | null> {
  const [row] = await db
    .select({ settings: sessions.settings })
    .from(sessions)
    .where(eq(sessions.guildId, guildId))
    .orderBy(desc(sessions.startedAt))
    .limit(1);
  if (!row) return null;
  const existing = new Set(
    (await db.select({ id: sounds.id }).from(sounds).where(eq(sounds.guildId, guildId))).map(
      (sound) => sound.id,
    ),
  );
  const soundIds = row.settings.soundIds.filter((id) => isUuid(id) && existing.has(id));
  return { ...row.settings, soundIds };
}

/** The bot was removed from a guild: its user-supplied data goes right away (S11). */
export async function deleteGuildData(db: Db, guildId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(sounds).where(eq(sounds.guildId, guildId));
    await tx.delete(sessions).where(eq(sessions.guildId, guildId));
    await tx.delete(guildSettings).where(eq(guildSettings.guildId, guildId));
  });
}
