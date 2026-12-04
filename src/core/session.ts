import type { Random } from "./random.js";
import { pickSound } from "./rarity.js";
import type { Rarity } from "./rarity.js";
import { nextDelay } from "./scheduler.js";
import type { Interval } from "./scheduler.js";

// The session as a pure state machine: `reduce(state, event)` returns the next state and the
// effects the Discord layer must carry out (play, timers, message edits, persistence, leaving).
// No discord.js, no clock, no Math.random here — `now` arrives with each event and the random
// source is injected, so every rule is unit-testable.

/** Paused with nobody listening for this long → leave and post the summary. */
export const EMPTY_GRACE_MS = 5 * 60_000;

/** What a session plays and how often. One swappable object, so live editing is a small step. */
export interface SessionSettings {
  soundIds: string[];
  interval: Interval;
}

export type EndReason =
  | "deactivated"
  | "empty"
  | "disconnectedByUser"
  | "connectionLost"
  | "channelGone"
  /** Every sound of the session was deleted from the library. */
  | "soundsGone";

/**
 * - active: someone is listening; a play is scheduled.
 * - paused: nobody (human) in the channel; the grace timer runs.
 * - suspended: the bot shut down cleanly; restored on the next boot.
 * - ended: final; the message shows the summary.
 */
export type SessionStatus = "active" | "paused" | "suspended" | "ended";

/** Persisted log entries: the restart record, the summary's counts and the later timeline. */
export type LogEntry =
  | { at: number; type: "start"; channelId: string }
  /** `rarity`: the sound's tier when it played; missing in entries from before tiers (Common). */
  | { at: number; type: "play"; soundId: string; rarity?: Rarity }
  | { at: number; type: "pause" }
  | { at: number; type: "resume" }
  | { at: number; type: "move"; channelId: string }
  | { at: number; type: "settings" }
  | { at: number; type: "suspend" }
  /**
   * `downSince`: after a crash (no `suspend` entry), when the bot was last seen alive, i.e. the
   * row's last write. Missing after a clean restart and in entries from before it existed.
   */
  | { at: number; type: "restore"; downSince?: number }
  | { at: number; type: "end"; reason: EndReason };

export interface SessionState {
  guildId: string;
  /** The voice channel the bot is in; changes when it's moved. */
  channelId: string;
  /**
   * Where the session message lives: the text chat of the channel it started in. Stays put when
   * the bot is moved, so the message keeps being edited in place.
   */
  messageChannelId: string;
  /** The session message; null until the Discord layer has posted it (or after it was deleted). */
  messageId: string | null;
  settings: SessionSettings;
  status: SessionStatus;
  startedAt: number;
  /** Listening time accumulated up to `resumedAt` (or up to the pause/suspend/end). */
  listenedMs: number;
  /** When the current active stretch began; null unless active. */
  resumedAt: number | null;
  plays: Record<string, number>;
  log: LogEntry[];
  endReason: EndReason | null;
}

export type SessionEvent =
  | {
      type: "start";
      now: number;
      guildId: string;
      channelId: string;
      settings: SessionSettings;
      humans: number;
    }
  /** The play timer fired. `rarities`: the session's sounds' current tiers (from the library). */
  | { type: "playDue"; now: number; rarities: ReadonlyMap<string, Rarity> }
  /** The shell couldn't play the sound picked at `playedAt` (no voice connection): it never ran. */
  | { type: "playFailed"; now: number; soundId: string; playedAt: number }
  | { type: "humansChanged"; now: number; humans: number }
  | { type: "graceExpired"; now: number }
  | { type: "deactivate"; now: number }
  | { type: "moved"; now: number; channelId: string; humans: number }
  | { type: "disconnectedByUser"; now: number }
  | { type: "connectionLost"; now: number }
  | { type: "channelGone"; now: number }
  | { type: "settingsChanged"; now: number; settings: SessionSettings }
  /** A sound's name or tier changed in the library: only the card needs redrawing. */
  | { type: "libraryChanged"; now: number }
  /** Sounds were deleted from the library: they leave the session; with none left, it ends. */
  | { type: "soundsDeleted"; now: number; soundIds: string[] }
  /** Clean shutdown: bank the listening time so the downtime isn't counted. */
  | { type: "suspend"; now: number }
  /**
   * Boot. `lastSeenAt` is when the row was last persisted: after a crash (no suspend), listening
   * time is counted up to there, not up to now.
   */
  | {
      type: "restore";
      now: number;
      lastSeenAt: number;
      humans: number;
      /** The session's sounds deleted while it was down (their audio couldn't be loaded). */
      missingSoundIds: string[];
      /** The voice channel no longer exists: close the session (after banking the time). */
      channelGone?: boolean;
    };

export type Effect =
  /** `at`: the play's log entry, so a failed play can be taken back (`playFailed`). */
  | { type: "play"; soundId: string; at: number }
  | { type: "schedulePlay"; delayMs: number }
  | { type: "cancelPlay" }
  | { type: "scheduleGrace"; delayMs: number }
  | { type: "cancelGrace" }
  /** Join (or rejoin after a restart) the session's voice channel. */
  | { type: "join"; channelId: string }
  | { type: "leave" }
  /** Re-render the session message (or the summary, once ended). */
  | { type: "updateMessage" }
  | { type: "persist" };

export interface Transition {
  state: SessionState;
  effects: Effect[];
}

export interface Deps {
  random: Random;
}

/** Listening time including the current active stretch. */
export function listenedMs(state: SessionState, now: number): number {
  return state.listenedMs + (state.resumedAt === null ? 0 : Math.max(0, now - state.resumedAt));
}

/**
 * How often the settings were changed: the edit form carries it, so a save based on settings
 * someone else has changed since is refused instead of silently overwriting theirs.
 */
export function settingsVersion(state: SessionState): number {
  return state.log.filter((entry) => entry.type === "settings").length;
}

/** Same sounds (in any order) and the same interval. */
export function sameSettings(a: SessionSettings, b: SessionSettings): boolean {
  const ids = new Set(a.soundIds);
  return (
    sameInterval(a.interval, b.interval) &&
    ids.size === new Set(b.soundIds).size &&
    b.soundIds.every((id) => ids.has(id))
  );
}

function sameInterval(a: Interval, b: Interval): boolean {
  return a.minMs === b.minMs && a.maxMs === b.maxMs;
}

/** Starts a session. The caller checked the settings (at least one sound, a valid interval). */
export function startSession(
  event: Extract<SessionEvent, { type: "start" }>,
  deps: Deps,
): Transition {
  const state: SessionState = {
    guildId: event.guildId,
    channelId: event.channelId,
    messageChannelId: event.channelId,
    messageId: null,
    settings: event.settings,
    status: "paused",
    startedAt: event.now,
    listenedMs: 0,
    resumedAt: null,
    plays: {},
    log: [{ at: event.now, type: "start", channelId: event.channelId }],
    endReason: null,
  };
  const effects: Effect[] = [{ type: "join", channelId: event.channelId }];
  const next =
    event.humans > 0 ? activate(state, event.now, deps, effects) : pause(state, event.now, effects);
  effects.push({ type: "updateMessage" }, { type: "persist" });
  return { state: next, effects };
}

export function reduce(state: SessionState, event: SessionEvent, deps: Deps): Transition {
  if (state.status === "ended" || event.type === "start") return { state, effects: [] };
  const effects: Effect[] = [];
  const { now } = event;

  switch (event.type) {
    case "playDue": {
      // A timer that fired after a pause/suspend is stale.
      if (state.status !== "active") return { state, effects: [] };
      const soundId = pickSound(state.settings.soundIds, event.rarities, deps.random);
      const rarity = event.rarities.get(soundId) ?? "common";
      const next: SessionState = {
        ...state,
        plays: { ...state.plays, [soundId]: (state.plays[soundId] ?? 0) + 1 },
        log: [...state.log, { at: now, type: "play", soundId, rarity }],
      };
      effects.push(
        { type: "play", soundId, at: now },
        { type: "schedulePlay", delayMs: nextDelay(state.settings.interval, deps.random) },
        { type: "updateMessage" },
        { type: "persist" },
      );
      return { state: next, effects };
    }

    case "playFailed": {
      // Not counted, not in the summary or timeline. The next play stays scheduled.
      const index = state.log.findLastIndex(
        (entry) =>
          entry.type === "play" && entry.soundId === event.soundId && entry.at === event.playedAt,
      );
      if (index === -1) return { state, effects: [] };
      const plays = { ...state.plays, [event.soundId]: (state.plays[event.soundId] ?? 1) - 1 };
      if (plays[event.soundId]! <= 0) delete plays[event.soundId];
      const next: SessionState = { ...state, plays, log: state.log.toSpliced(index, 1) };
      // Suspended: the "restarting" card stays (as for libraryChanged).
      if (state.status === "suspended") return { state: next, effects: [{ type: "persist" }] };
      return { state: next, effects: [{ type: "updateMessage" }, { type: "persist" }] };
    }

    case "humansChanged":
      return applyHumans(state, now, event.humans, deps);

    case "graceExpired":
      if (state.status !== "paused") return { state, effects: [] };
      return end(state, now, "empty");

    case "deactivate":
      return end(state, now, "deactivated");

    case "disconnectedByUser":
      return end(state, now, "disconnectedByUser");

    case "connectionLost":
      return end(state, now, "connectionLost");

    case "channelGone":
      return end(state, now, "channelGone");

    case "moved": {
      // Same channel: the shell reports every channel change of the bot, our own join included.
      if (state.status === "suspended" || event.channelId === state.channelId) {
        return { state, effects: [] };
      }
      const moved: SessionState = {
        ...state,
        channelId: event.channelId,
        log: [...state.log, { at: now, type: "move", channelId: event.channelId }],
      };
      const after = applyHumans(moved, now, event.humans, deps);
      return { state: after.state, effects: withMessageAndPersist(after.effects) };
    }

    case "settingsChanged": {
      // A save without changes isn't a change: no log entry, the pending delay stays.
      if (sameSettings(state.settings, event.settings)) return { state, effects: [] };
      const changed: SessionState = {
        ...state,
        settings: event.settings,
        log: [...state.log, { at: now, type: "settings" }],
      };
      // New sounds only affect the next pick; a new interval draws a new delay.
      if (
        state.status === "active" &&
        !sameInterval(state.settings.interval, event.settings.interval)
      ) {
        effects.push(
          { type: "cancelPlay" },
          { type: "schedulePlay", delayMs: nextDelay(event.settings.interval, deps.random) },
        );
      }
      effects.push({ type: "updateMessage" }, { type: "persist" });
      return { state: changed, effects };
    }

    case "soundsDeleted": {
      const next = withoutSounds(state, now, event.soundIds);
      if (next === null) return end(state, now, "soundsGone");
      if (next === state) return { state, effects: [] };
      // The interval is unchanged, so the pending delay stays.
      return { state: next, effects: [{ type: "updateMessage" }, { type: "persist" }] };
    }

    case "libraryChanged":
      // Suspended: the "restarting" card stays until the next boot rewrites it anyway.
      if (state.status === "suspended") return { state, effects: [] };
      return { state, effects: [{ type: "updateMessage" }] };

    case "suspend": {
      if (state.status === "suspended") return { state, effects: [] };
      const next: SessionState = {
        ...state,
        status: "suspended",
        listenedMs: listenedMs(state, now),
        resumedAt: null,
        log: [...state.log, { at: now, type: "suspend" }],
      };
      // updateMessage: the card says "restarting" until the next boot rewrites it.
      effects.push(
        { type: "cancelPlay" },
        { type: "cancelGrace" },
        { type: "updateMessage" },
        { type: "persist" },
      );
      return { state: next, effects };
    }

    case "restore": {
      // After a crash the row still says active: count up to its last write, not the downtime.
      const banked =
        state.resumedAt === null
          ? state.listenedMs
          : state.listenedMs + Math.max(0, event.lastSeenAt - state.resumedAt);
      const restored: SessionState = {
        ...state,
        status: "paused",
        listenedMs: banked,
        resumedAt: null,
        log: [
          ...state.log,
          state.status === "suspended"
            ? { at: now, type: "restore" }
            : { at: now, type: "restore", downSince: event.lastSeenAt },
        ],
      };
      if (event.channelGone) return end(restored, now, "channelGone");
      const remaining = withoutSounds(restored, now, event.missingSoundIds);
      if (remaining === null) return end(restored, now, "soundsGone");
      if (event.humans === 0) return end(remaining, now, "empty");
      effects.push({ type: "join", channelId: state.channelId });
      const next = activate(remaining, now, deps, effects);
      effects.push({ type: "updateMessage" }, { type: "persist" });
      return { state: next, effects };
    }
  }
}

/**
 * The state without these sounds, logged as a settings change; the same state if it didn't use
 * any of them; null if none would be left.
 */
function withoutSounds(state: SessionState, now: number, soundIds: string[]): SessionState | null {
  const gone = new Set(soundIds);
  if (!state.settings.soundIds.some((id) => gone.has(id))) return state;
  const kept = state.settings.soundIds.filter((id) => !gone.has(id));
  if (kept.length === 0) return null;
  return {
    ...state,
    settings: { ...state.settings, soundIds: kept },
    log: [...state.log, { at: now, type: "settings" }],
  };
}

function applyHumans(state: SessionState, now: number, humans: number, deps: Deps): Transition {
  const effects: Effect[] = [];
  if (state.status === "active" && humans === 0) {
    const next = pause(state, now, effects);
    effects.push({ type: "updateMessage" }, { type: "persist" });
    return { state: next, effects };
  }
  if (state.status === "paused" && humans > 0) {
    effects.push({ type: "cancelGrace" });
    const next = activate(state, now, deps, effects, true);
    effects.push({ type: "updateMessage" }, { type: "persist" });
    return { state: next, effects };
  }
  return { state, effects };
}

function activate(
  state: SessionState,
  now: number,
  deps: Deps,
  effects: Effect[],
  logResume = false,
): SessionState {
  effects.push({ type: "schedulePlay", delayMs: nextDelay(state.settings.interval, deps.random) });
  return {
    ...state,
    status: "active",
    resumedAt: now,
    log: logResume ? [...state.log, { at: now, type: "resume" }] : state.log,
  };
}

function pause(state: SessionState, now: number, effects: Effect[]): SessionState {
  effects.push({ type: "cancelPlay" }, { type: "scheduleGrace", delayMs: EMPTY_GRACE_MS });
  const wasActive = state.status === "active";
  return {
    ...state,
    status: "paused",
    listenedMs: listenedMs(state, now),
    resumedAt: null,
    log: wasActive ? [...state.log, { at: now, type: "pause" }] : state.log,
  };
}

function end(state: SessionState, now: number, reason: EndReason): Transition {
  const next: SessionState = {
    ...state,
    status: "ended",
    listenedMs: listenedMs(state, now),
    resumedAt: null,
    endReason: reason,
    log: [...state.log, { at: now, type: "end", reason }],
  };
  const effects: Effect[] = [{ type: "cancelPlay" }, { type: "cancelGrace" }];
  // Already out of the channel in these cases; reconnecting to leave would fight a moderator.
  if (reason !== "disconnectedByUser" && reason !== "connectionLost" && reason !== "channelGone") {
    effects.push({ type: "leave" });
  }
  effects.push({ type: "updateMessage" }, { type: "persist" });
  return { state: next, effects };
}

function withMessageAndPersist(effects: Effect[]): Effect[] {
  const extra: Effect[] = [];
  if (!effects.some((effect) => effect.type === "updateMessage"))
    extra.push({ type: "updateMessage" });
  if (!effects.some((effect) => effect.type === "persist")) extra.push({ type: "persist" });
  return [...effects, ...extra];
}
