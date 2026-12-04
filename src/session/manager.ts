import { Readable } from "node:stream";
import {
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
} from "@discordjs/voice";
import type { AudioPlayer, VoiceConnection } from "@discordjs/voice";
import {
  AttachmentBuilder,
  DiscordAPIError,
  MessageFlags,
  PermissionFlagsBits,
  RESTJSONErrorCodes,
} from "discord.js";
import type { Client, SendableChannels, VoiceBasedChannel, VoiceState } from "discord.js";
import type { Random } from "../core/random.js";
import type { Rarity } from "../core/rarity.js";
import { reduce, settingsVersion, startSession } from "../core/session.js";
import { timelineModel } from "../core/timeline.js";
import type { Effect, SessionEvent, SessionSettings, SessionState } from "../core/session.js";
import type { Db } from "../db/client.js";
import { createSession, openSessions, saveSession } from "../db/sessions.js";
import type { StoredSession } from "../db/sessions.js";
import { listSounds, loadAudio } from "../db/sounds.js";
import type { SoundMeta } from "../db/sounds.js";
import { humansIn } from "../discord/permissions.js";
import { logEvent } from "../log.js";
import { captureError } from "../sentry.js";
import { timelinePng } from "../timeline/png.js";
import { renderSession, TIMELINE_FILE } from "./render.js";

// The imperative shell around the core state machine (src/core/session.ts): it turns Discord
// happenings into events, and the core's effects into voice playback, timers, message edits and
// database writes. All rules live in the core; this file only carries them out.

/** Attempts to rejoin after a connection drop that didn't recover by itself. */
const REJOIN_ATTEMPTS = 3;

const MISSING_PERMISSIONS = RESTJSONErrorCodes.MissingPermissions;

/** Errors that mean the card's channel is out of reach for good, not a hiccup. */
const LOST_ACCESS = new Set<number | string>([
  RESTJSONErrorCodes.MissingAccess,
  RESTJSONErrorCodes.MissingPermissions,
  RESTJSONErrorCodes.UnknownChannel,
]);

/**
 * Waits between attempts at what must not be lost to a database blip: restoring a session on
 * boot, and its final write. A row left open would block /activate in its guild until a restart.
 */
const RETRY_DELAYS_MS = [1_000, 3_000];

interface SoundInfo {
  name: string;
  rarity: Rarity;
}

class LiveSession {
  playTimer: NodeJS.Timeout | null = null;
  graceTimer: NodeJS.Timeout | null = null;
  connection: VoiceConnection | null = null;
  readonly player: AudioPlayer = createAudioPlayer({
    behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
  });
  /** Serialises events per guild: each runs its effects before the next is reduced. */
  chain: Promise<void> = Promise.resolve();
  /** Ended or suspended and cleaned up; later events (e.g. our own leave echoing back) are no-ops. */
  finished = false;
  /** The bot lost access to the card's text channel: stop editing it until the next boot. */
  messageBlocked = false;

  constructor(
    readonly id: string,
    public state: SessionState,
    /** Ogg Opus per sound, loaded once (never per play). */
    readonly audio: Map<string, Buffer>,
    /** Name and tier of every library sound (deleted ones keep theirs for the summary). */
    readonly sounds: Map<string, SoundInfo>,
  ) {
    // Without a listener, a broken stream's `error` event would crash the process.
    this.player.on("error", (error) => captureError(`Session ${id}: playback failed:`, error));
  }

  names(): Map<string, string> {
    return new Map([...this.sounds].map(([id, sound]) => [id, sound.name]));
  }

  /** The timer's event: carries the tiers so the core can weight the pick. */
  playDue(): SessionEvent {
    const rarities = new Map([...this.sounds].map(([id, sound]) => [id, sound.rarity]));
    return { type: "playDue", now: Date.now(), rarities };
  }

  clearTimers(): void {
    if (this.playTimer) clearTimeout(this.playTimer);
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.playTimer = this.graceTimer = null;
  }
}

export type StartResult = { ok: true } | { ok: false; error: string };

export type EditResult =
  | { ok: true }
  | { ok: false; error: string }
  /** Someone else saved first: what the session is set to now. */
  | { ok: false; stale: SessionSettings; names: ReadonlyMap<string, string> };

export class SessionManager {
  private readonly live = new Map<string, LiveSession>();
  /** Open sessions of guilds that were unavailable (outage) at boot: restored on guildAvailable. */
  private readonly pendingRestores = new Map<string, StoredSession>();

  constructor(
    private readonly client: Client<true>,
    private readonly db: Db,
    private readonly random: Random = Math.random,
  ) {}

  /** The running session's state for a guild, if any. */
  get(guildId: string): { id: string; state: SessionState } | undefined {
    const live = this.live.get(guildId);
    return live && { id: live.id, state: live.state };
  }

  async start(channel: VoiceBasedChannel, settings: SessionSettings): Promise<StartResult> {
    const guildId = channel.guild.id;
    if (this.live.has(guildId)) return { ok: false, error: "A session is already running here." };

    const { audio, sounds } = await this.loadSounds(guildId, settings.soundIds);
    const soundIds = settings.soundIds.filter((id) => audio.has(id));
    if (soundIds.length === 0) return { ok: false, error: "None of those sounds exist anymore." };

    const now = Date.now();
    const { state, effects } = startSession(
      {
        type: "start",
        now,
        guildId,
        channelId: channel.id,
        settings: { ...settings, soundIds },
        humans: humansIn(channel),
      },
      { random: this.random },
    );
    const id = await createSession(this.db, state, now);
    if (!id) return { ok: false, error: "A session is already running here." };

    const live = new LiveSession(id, state, audio, sounds);
    this.live.set(guildId, live);
    logEvent("session.start", { guildId, sessionId: id, sounds: soundIds.length });
    await this.enqueue(live, () => this.apply(live, effects));
    return { ok: true };
  }

  dispatch(guildId: string, event: SessionEvent): Promise<void> {
    const live = this.live.get(guildId);
    return live ? this.send(live, event) : Promise.resolve();
  }

  /** An event for this session object, not whatever session the guild has by then. */
  private send(live: LiveSession, event: SessionEvent): Promise<void> {
    return this.enqueue(live, async () => {
      // Queued before the end, or before forget(): nothing may re-arm a timer now.
      if (live.finished) return;
      const { state, effects } = reduce(live.state, event, { random: this.random });
      live.state = state;
      await this.apply(live, effects);
    });
  }

  /**
   * Live editing. Runs in the guild's chain, so it can't interleave with a play or the end.
   * `baseVersion` is the settings version the form was opened on: if someone saved in between,
   * nothing is applied and the caller gets the current settings instead.
   */
  async changeSettings(
    guildId: string,
    sessionId: string,
    baseVersion: number,
    settings: SessionSettings,
    by: string,
  ): Promise<EditResult> {
    const ended: EditResult = { ok: false, error: "That session already ended." };
    const live = this.live.get(guildId);
    if (!live || live.id !== sessionId) return ended;

    // Stays like this if the task throws (enqueue reports the error).
    let result: EditResult = { ok: false, error: "Saving failed. Try again." };
    await this.enqueue(live, async () => {
      if (live.finished || this.live.get(guildId) !== live) {
        result = ended;
        return;
      }
      if (settingsVersion(live.state) !== baseVersion) {
        result = { ok: false, stale: live.state.settings, names: live.names() };
        return;
      }

      const missing = settings.soundIds.filter((id) => !live.audio.has(id));
      const [loaded, list] = await Promise.all([
        loadAudio(this.db, guildId, missing),
        listSounds(this.db, guildId),
      ]);
      for (const [id, audio] of loaded) live.audio.set(id, audio);
      const soundIds = settings.soundIds.filter((id) => live.audio.has(id));
      if (soundIds.length === 0) {
        result = { ok: false, error: "None of those sounds exist anymore." };
        return;
      }
      // Loaded audio = the current sounds. Names are merged, not replaced: sounds deleted
      // mid-session keep their name for the summary; added and renamed ones are picked up.
      for (const id of live.audio.keys()) if (!soundIds.includes(id)) live.audio.delete(id);
      for (const sound of list) live.sounds.set(sound.id, toInfo(sound));

      const { state, effects } = reduce(
        live.state,
        { type: "settingsChanged", now: Date.now(), settings: { ...settings, soundIds } },
        { random: this.random },
      );
      live.state = state;
      await this.apply(live, effects);
      if (effects.length > 0) {
        logEvent("session.edit", { guildId, sessionId, by, sounds: soundIds.length });
      }
      result = { ok: true };
    });
    return result;
  }

  /** A sound was deleted from the library: it leaves the running session (which may end). */
  soundDeleted(guildId: string, soundId: string): Promise<void> {
    const live = this.live.get(guildId);
    if (!live) return Promise.resolve();
    return this.enqueue(live, async () => {
      if (live.finished) return;
      const { state, effects } = reduce(
        live.state,
        { type: "soundsDeleted", now: Date.now(), soundIds: [soundId] },
        { random: this.random },
      );
      live.state = state;
      // A play already under way finishes; it's never picked again.
      live.audio.delete(soundId);
      await this.apply(live, effects);
    });
  }

  /** Dev `/trigger`: play a sound now, picked like the timer would. */
  playNow(guildId: string): Promise<void> {
    const live = this.live.get(guildId);
    return live ? this.dispatch(guildId, live.playDue()) : Promise.resolve();
  }

  /** A sound was renamed or re-tiered: the next pick uses the new tier, the card is redrawn. */
  soundUpdated(guildId: string, sound: SoundMeta): Promise<void> {
    const live = this.live.get(guildId);
    if (!live?.sounds.has(sound.id)) return Promise.resolve();
    return this.enqueue(live, async () => {
      if (live.finished) return;
      live.sounds.set(sound.id, toInfo(sound));
      const { state, effects } = reduce(
        live.state,
        { type: "libraryChanged", now: Date.now() },
        { random: this.random },
      );
      live.state = state;
      await this.apply(live, effects);
    });
  }

  /** Sends the bot to another voice channel; voiceStateUpdate then reports the move. */
  moveTo(channel: VoiceBasedChannel): void {
    const live = this.live.get(channel.guild.id);
    live?.connection?.rejoin({ channelId: channel.id, selfDeaf: true, selfMute: false });
  }

  /** voiceStateUpdate: listeners joining/leaving, and the bot itself moved or kicked. */
  onVoiceState(before: VoiceState, after: VoiceState): void {
    const live = this.live.get(after.guild.id);
    if (!live) return;
    const now = Date.now();

    if (after.id === this.client.user.id) {
      if (after.channelId === null) {
        // Kicked or disconnected by someone. Our own leave arrives after the session finished
        // (no-op), or after a shutdown removed it.
        void this.dispatch(after.guild.id, { type: "disconnectedByUser", now });
      } else if (after.channelId !== before.channelId) {
        // Every channel change, not just one away from the state's channel: that lags behind
        // the queue, so a quick move away and back would be lost. The core ignores no-ops.
        void this.dispatch(after.guild.id, {
          type: "moved",
          now,
          channelId: after.channelId,
          humans: humansIn(after.channel),
        });
      }
      return;
    }

    const channelId = live.state.channelId;
    if (before.channelId !== channelId && after.channelId !== channelId) return;
    const channel = after.guild.channels.cache.get(channelId);
    void this.dispatch(after.guild.id, {
      type: "humansChanged",
      now,
      humans: channel?.isVoiceBased() ? humansIn(channel) : 0,
    });
  }

  /** channelDelete: a session whose voice channel is gone ends. */
  onChannelDeleted(guildId: string, channelId: string): void {
    if (this.live.get(guildId)?.state.channelId === channelId) {
      void this.dispatch(guildId, { type: "channelGone", now: Date.now() });
    }
  }

  /** guildDelete: the bot was removed; drop the session without touching Discord. */
  forget(guildId: string): void {
    this.pendingRestores.delete(guildId);
    const live = this.live.get(guildId);
    if (!live) return;
    live.finished = true;
    live.clearTimers();
    live.player.stop(true);
    // Only the local object: there's no voice state to send for a guild we're no longer in.
    live.connection?.destroy(false);
    live.connection = null;
    this.live.delete(guildId);
  }

  /** Boot: rejoin or close every session that was open when the bot last stopped. */
  async restoreAll(): Promise<void> {
    const stored = await withRetry(() => openSessions(this.db));
    for (const session of stored) {
      const guild = this.client.guilds.cache.get(session.state.guildId);
      if (guild && !guild.available) {
        // An outage, not a deleted channel: wait for the guild instead of closing the session.
        this.pendingRestores.set(guild.id, session);
        logEvent("session.restoreDeferred", { guildId: guild.id, sessionId: session.id });
        continue;
      }
      await this.restore(session);
    }
  }

  /** guildAvailable: a guild that was down at boot is back; restore its session now. */
  onGuildAvailable(guildId: string): void {
    const session = this.pendingRestores.get(guildId);
    if (!session) return;
    this.pendingRestores.delete(guildId);
    void this.restore(session);
  }

  private async restore(stored: StoredSession): Promise<void> {
    const { guildId, channelId } = stored.state;
    try {
      // Only loading can throw: dispatch reports its own errors.
      const { audio, sounds } = await withRetry(() =>
        this.loadSounds(guildId, stored.state.settings.soundIds),
      );
      // Deleted while the bot was down: no audio to load. The core drops them (or ends).
      const missingSoundIds = stored.state.settings.soundIds.filter((id) => !audio.has(id));
      const live = new LiveSession(stored.id, stored.state, audio, sounds);
      this.live.set(guildId, live);
      const channel = this.client.guilds.cache.get(guildId)?.channels.cache.get(channelId);
      // Always "restore", even for a deleted channel: the core needs lastSeenAt to leave a
      // crash's downtime out of the listening time.
      const exists = channel?.isVoiceBased() === true;
      await this.send(live, {
        type: "restore",
        now: Date.now(),
        lastSeenAt: stored.lastSeenAt,
        humans: exists ? humansIn(channel) : 0,
        missingSoundIds,
        channelGone: !exists,
      });
      logEvent("session.restore", { guildId, sessionId: stored.id, status: live.state.status });
    } catch (error) {
      captureError(`Restoring session ${stored.id} failed:`, error);
    }
  }

  /** Clean shutdown: bank listening time and leave voice; restoreAll picks it up on boot. */
  async suspendAll(): Promise<void> {
    await Promise.all(
      [...this.live.keys()].map((guildId) =>
        this.dispatch(guildId, { type: "suspend", now: Date.now() }),
      ),
    );
  }

  private enqueue(live: LiveSession, task: () => Promise<void>): Promise<void> {
    const run = live.chain.then(task).catch((error: unknown) => {
      captureError(`Session ${live.id} failed to apply an event:`, error);
    });
    live.chain = run;
    return run;
  }

  private async apply(live: LiveSession, effects: Effect[]): Promise<void> {
    for (const effect of effects) {
      try {
        await this.run(live, effect);
      } catch (error) {
        captureError(`Session ${live.id}: effect "${effect.type}" failed:`, error);
      }
    }
    // Once only: leaving voice echoes back as a voiceStateUpdate, queued behind this event.
    if (!live.finished && (live.state.status === "ended" || live.state.status === "suspended")) {
      live.finished = true;
      live.clearTimers();
      live.player.stop(true);
      // Also when the core didn't leave (kicked, connection lost, channel gone): the bot is out
      // already, but the local connection would keep its listeners and this session's audio.
      this.disconnect(live);
      if (this.live.get(live.state.guildId) === live) this.live.delete(live.state.guildId);
      if (live.state.status === "ended") {
        logEvent("session.end", {
          guildId: live.state.guildId,
          sessionId: live.id,
          reason: live.state.endReason,
        });
      }
    }
  }

  private async run(live: LiveSession, effect: Effect): Promise<void> {
    switch (effect.type) {
      case "play":
        return this.play(live, effect.soundId, effect.at);
      case "schedulePlay":
        if (live.playTimer) clearTimeout(live.playTimer);
        live.playTimer = setTimeout(() => {
          live.playTimer = null;
          void this.send(live, live.playDue());
        }, effect.delayMs);
        return;
      case "cancelPlay":
        if (live.playTimer) clearTimeout(live.playTimer);
        live.playTimer = null;
        return;
      case "scheduleGrace":
        if (live.graceTimer) clearTimeout(live.graceTimer);
        live.graceTimer = setTimeout(() => {
          live.graceTimer = null;
          void this.send(live, { type: "graceExpired", now: Date.now() });
        }, effect.delayMs);
        return;
      case "cancelGrace":
        if (live.graceTimer) clearTimeout(live.graceTimer);
        live.graceTimer = null;
        return;
      case "join":
        return this.join(live, effect.channelId);
      case "leave":
        this.disconnect(live);
        return;
      case "updateMessage":
        return this.updateMessage(live);
      case "persist": {
        const save = () => saveSession(this.db, live.id, live.state, Date.now());
        // The last write: lost, the row stays open and blocks /activate until a restart.
        const final = live.state.status === "ended" || live.state.status === "suspended";
        return final ? withRetry(save) : save();
      }
    }
  }

  private async play(live: LiveSession, soundId: string, playedAt: number): Promise<void> {
    const audio = live.audio.get(soundId);
    const connection = live.connection;
    const ready =
      audio !== undefined &&
      connection !== null &&
      (await entersState(connection, VoiceConnectionStatus.Ready, 10_000).then(
        () => true,
        () => false,
      ));
    if (!ready) {
      // The core counted it already: take it back, so the summary shows only what was heard.
      logEvent("session.playFailed", { guildId: live.state.guildId, sessionId: live.id, soundId });
      void this.send(live, { type: "playFailed", now: Date.now(), soundId, playedAt });
      return;
    }
    live.player.play(
      createAudioResource(Readable.from([audio]), { inputType: StreamType.OggOpus }),
    );
    logEvent("session.play", { guildId: live.state.guildId, sessionId: live.id, soundId });
  }

  private join(live: LiveSession, channelId: string): void {
    const guild = this.client.guilds.cache.get(live.state.guildId);
    if (!guild) return;
    const connection = joinVoiceChannel({
      channelId,
      guildId: guild.id,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: true,
    });
    if (live.connection === connection) return;
    live.connection = connection;
    connection.subscribe(live.player);
    connection.on("error", (error) => captureError(`Voice connection error (${live.id}):`, error));
    connection.on(VoiceConnectionStatus.Disconnected, () => void this.recover(live, connection));
  }

  /**
   * The @discordjs/voice reconnect pattern: a connection that starts reconnecting within 5 s was
   * moved or blipped. Otherwise try rejoining; if that fails too, the session ends. A kick is
   * reported separately (voiceStateUpdate → disconnectedByUser) and ends the session first.
   */
  private async recover(live: LiveSession, connection: VoiceConnection): Promise<void> {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]);
      return;
    } catch {
      // Not reconnecting by itself.
    }
    for (let attempt = 1; attempt <= REJOIN_ATTEMPTS; attempt++) {
      if (this.live.get(live.state.guildId) !== live || live.connection !== connection) return;
      connection.rejoin();
      try {
        await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
        logEvent("voice.rejoined", { guildId: live.state.guildId, attempt });
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
      }
    }
    await this.send(live, { type: "connectionLost", now: Date.now() });
  }

  private disconnect(live: LiveSession): void {
    const connection = live.connection;
    live.connection = null;
    if (connection && connection.state.status !== VoiceConnectionStatus.Destroyed) {
      connection.destroy();
    }
  }

  /** Edits the session message in place; posts a new one if it was never posted or deleted. */
  private async updateMessage(live: LiveSession): Promise<void> {
    if (live.messageBlocked) return;
    try {
      await this.editOrPost(live, true).catch(async (error: unknown) => {
        // Missing Permissions may be about the image alone (Attach Files denied in a way the
        // permission check didn't see): try once more without it before giving up on the card.
        if (!(error instanceof DiscordAPIError && error.code === MISSING_PERMISSIONS)) throw error;
        await this.editOrPost(live, false);
        logEvent("session.imageRefused", { guildId: live.state.guildId, sessionId: live.id });
      });
    } catch (error) {
      // A server took the bot's access away: every later edit would fail the same way, one error
      // report per play. The session itself carries on.
      if (error instanceof DiscordAPIError && LOST_ACCESS.has(error.code)) {
        live.messageBlocked = true;
        logEvent("session.messageBlocked", {
          guildId: live.state.guildId,
          sessionId: live.id,
          code: error.code,
        });
        return;
      }
      throw error;
    }
  }

  private async editOrPost(live: LiveSession, withImage: boolean): Promise<void> {
    const channel = this.client.channels.cache.get(live.state.messageChannelId);
    if (!channel?.isSendable()) return;
    // Without Attach Files the whole edit would fail: the summary goes out without its image.
    const files = withImage && this.canAttach(channel) ? await this.summaryFiles(live) : [];
    const components = renderSession(
      live.id,
      live.state,
      live.sounds,
      Date.now(),
      files.length > 0,
    );

    if (live.state.messageId) {
      try {
        // attachments: [] keeps nothing from before; files adds the timeline, if any.
        await channel.messages.edit(live.state.messageId, { components, files, attachments: [] });
        return;
      } catch (error) {
        if (!(
          error instanceof DiscordAPIError && error.code === RESTJSONErrorCodes.UnknownMessage
        )) {
          throw error;
        }
      }
    }
    const message = await channel.send({ components, files, flags: MessageFlags.IsComponentsV2 });
    live.state = { ...live.state, messageId: message.id };
  }

  /**
   * The summary's timeline image (none while running, or when nothing played). A failed render
   * costs only the image, never the summary.
   */
  private canAttach(channel: SendableChannels): boolean {
    if (channel.isDMBased()) return true;
    return channel.permissionsFor(this.client.user)?.has(PermissionFlagsBits.AttachFiles) ?? false;
  }

  private async summaryFiles(live: LiveSession): Promise<AttachmentBuilder[]> {
    // Raw names: the image isn't Markdown (renderSession escapes its own copy).
    const model = timelineModel(live.state, live.sounds);
    if (!model) return [];
    try {
      return [new AttachmentBuilder(await timelinePng(model), { name: TIMELINE_FILE })];
    } catch (error) {
      captureError(`Session ${live.id}: timeline image failed:`, error);
      return [];
    }
  }

  private async loadSounds(guildId: string, soundIds: readonly string[]) {
    const [audio, list] = await Promise.all([
      loadAudio(this.db, guildId, soundIds),
      listSounds(this.db, guildId),
    ]);
    return { audio, sounds: new Map(list.map((sound) => [sound.id, toInfo(sound)])) };
  }
}

async function withRetry<T>(task: () => Promise<T>): Promise<T> {
  for (const delayMs of RETRY_DELAYS_MS) {
    try {
      return await task();
    } catch (error) {
      console.warn(`Retrying in ${delayMs} ms after: ${String(error)}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return task();
}

function toInfo(sound: SoundMeta): SoundInfo {
  return { name: sound.name, rarity: sound.rarity };
}
