import { Events } from "discord.js";
import type { Client, CloseEvent, DMChannel, Guild, GuildChannel, VoiceState } from "discord.js";
import { app } from "../app.js";
import { deleteGuildData } from "../db/sessions.js";
import { loadRarityEmojis } from "../discord/rarity.js";
import { logEvent } from "../log.js";
import { captureError } from "../sentry.js";
import { SessionManager } from "../session/manager.js";
import type { BotEvent } from "../types.js";
import interactionCreate from "./interaction-create.js";

const ready = {
  name: Events.ClientReady,
  once: true,
  async execute(client: Client<true>) {
    console.log(`Logged in as ${client.user.tag}.`);
    // Before restoring: restored cards are redrawn with the icons.
    await loadRarityEmojis(client);
    const sessions = new SessionManager(client, app().db);
    app().sessions = sessions;
    await sessions.restoreAll();
  },
} satisfies BotEvent;

const voiceStateUpdate = {
  name: Events.VoiceStateUpdate,
  execute: (before: VoiceState, after: VoiceState) => app().sessions?.onVoiceState(before, after),
} satisfies BotEvent;

const channelDelete = {
  name: Events.ChannelDelete,
  execute(channel: DMChannel | GuildChannel) {
    if ("guildId" in channel) app().sessions?.onChannelDeleted(channel.guildId, channel.id);
  },
} satisfies BotEvent;

/** Back after an outage: restores a session that couldn't be restored at boot. */
const guildAvailable = {
  name: Events.GuildAvailable,
  execute: (guild: Guild) => app().sessions?.onGuildAvailable(guild.id),
} satisfies BotEvent;

/** Removed from a server: its user-supplied data goes right away (S11). */
const guildDelete = {
  name: Events.GuildDelete,
  async execute(guild: Guild) {
    // `available: false` is an outage, not a removal.
    if (!guild.available) return;
    app().sessions?.forget(guild.id);
    await deleteGuildData(app().db, guild.id);
    logEvent("guild.removed", { guildId: guild.id });
  },
} satisfies BotEvent;

// Gateway health. Without an `error` listener an error event would throw and
// take the process down. discord.js reconnects by itself; these are for logs.
const clientError = {
  name: Events.Error,
  execute: (error: Error) => captureError("Discord client error:", error),
} satisfies BotEvent;

const clientWarn = {
  name: Events.Warn,
  execute: (message: string) => console.warn(`Discord client warning: ${message}`),
} satisfies BotEvent;

const shardDisconnect = {
  name: Events.ShardDisconnect,
  execute: (event: CloseEvent, shardId: number) =>
    console.warn(`Gateway shard ${shardId} disconnected (code ${event.code}).`),
} satisfies BotEvent;

const shardResume = {
  name: Events.ShardResume,
  execute: (shardId: number, replayed: number) =>
    console.info(`Gateway shard ${shardId} resumed (${replayed} events replayed).`),
} satisfies BotEvent;

// Statically imported for the same reason as commands/index.ts.
export const events: BotEvent[] = [
  ready,
  interactionCreate,
  voiceStateUpdate,
  channelDelete,
  guildAvailable,
  guildDelete,
  clientError,
  clientWarn,
  shardDisconnect,
  shardResume,
];

export function loadEvents(client: Client) {
  for (const event of events) {
    const listener = (...args: unknown[]) => {
      void Promise.resolve(event.execute(...args)).catch((error: unknown) => {
        captureError(`Event "${event.name}" handler failed:`, error);
      });
    };
    if (event.once) client.once(event.name, listener);
    else client.on(event.name, listener);
  }
}
