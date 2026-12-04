import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { RARITIES } from "../core/rarity.js";
import type { Rarity } from "../core/rarity.js";
import type { EndReason, LogEntry, SessionSettings, SessionStatus } from "../core/session.js";

// Postgres is the source of truth, audio included (docs/adr/0001).

/** Drizzle has no built-in bytea; drivers return a Buffer (postgres-js) or Uint8Array (PGlite). */
const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (value) => (Buffer.isBuffer(value) ? value : Buffer.from(value)),
});

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const sounds = pgTable(
  "sounds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    guildId: text("guild_id").notNull(),
    name: text("name").notNull(),
    durationMs: integer("duration_ms").notNull(),
    /** Ogg Opus, ready to send to Discord as-is. Never select this in lists. */
    audio: bytea("audio").notNull(),
    /** Discord user ID, shown in /sounds list (S5). */
    uploadedBy: text("uploaded_by").notNull(),
    createdAt: createdAt(),
    /** How often it plays relative to the others (src/core/rarity.ts, docs/adr/0006). */
    rarity: text("rarity").$type<Rarity>().notNull().default("common"),
  },
  (t) => [
    // Names are unique per server, ignoring case; also serves lookups by guild.
    uniqueIndex("sounds_guild_name_unique").on(t.guildId, sql`lower(${t.name})`),
    check(
      "sounds_rarity_check",
      sql.raw(`rarity in (${RARITIES.map((tier) => `'${tier}'`).join(", ")})`),
    ),
  ],
);

/** Per-server settings from /settings. No row means the defaults (db/guild-settings.ts). */
export const guildSettings = pgTable("guild_settings", {
  guildId: text("guild_id").primaryKey(),
  /** Members with this role are managers, like Manage Server (docs/design.md, "Permissions"). */
  managerRoleId: text("manager_role_id"),
  /** Longest sound an import keeps; null means DEFAULT_MAX_SOUND_MS. Existing sounds keep theirs. */
  maxSoundMs: integer("max_sound_ms"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    guildId: text("guild_id").notNull(),
    channelId: text("channel_id").notNull(),
    messageChannelId: text("message_channel_id").notNull(),
    messageId: text("message_id"),
    status: text("status").$type<SessionStatus>().notNull(),
    settings: jsonb("settings").$type<SessionSettings>().notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    listenedMs: bigint("listened_ms", { mode: "number" }).notNull(),
    resumedAt: timestamp("resumed_at", { withTimezone: true }),
    plays: jsonb("plays").$type<Record<string, number>>().notNull(),
    log: jsonb("log").$type<LogEntry[]>().notNull(),
    endReason: text("end_reason").$type<EndReason>(),
    /** Last write: after a crash, listening time is counted up to here (the core's lastSeenAt). */
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    // One open session per server: a bot can only be in one voice channel per guild.
    uniqueIndex("sessions_one_open_per_guild")
      .on(t.guildId)
      .where(sql`${t.status} <> 'ended'`),
    // "Prefill from the server's last session".
    index("sessions_guild_started").on(t.guildId, t.startedAt),
  ],
);
