import { rarityRank } from "./rarity.js";
import type { Rarity } from "./rarity.js";
import { EMPTY_GRACE_MS, listenedMs } from "./session.js";
import type { EndReason, SessionState } from "./session.js";
import { sortCounts, summaryTitle, times } from "./summary.js";
import type { SoundCount } from "./summary.js";

// What the session message says, as plain data. The Discord layer turns it into a Components V2
// card. Sound names arrive already Markdown-escaped. Never reveals when the next sound plays.

export interface SessionView {
  tone: "active" | "dormant" | "ended";
  title: string;
  lines: string[];
  /** Show the Edit and Deactivate buttons. */
  controls: boolean;
  /** The rarest tier played so far (as recorded at play time); null before the first play. */
  rarest: Rarity | null;
}

/** A library sound as the card shows it: name (already escaped) and current tier. */
export interface ViewSound {
  name: string;
  rarity: Rarity;
}

/** The tier's icon; injected so the core knows no emoji (the Discord layer picks them). */
export type IconFor = (rarity: Rarity) => string;

export const DELETED: ViewSound = { name: "a deleted sound", rarity: "common" };

const END_REASONS: Record<EndReason, string> = {
  deactivated: "Deactivated.",
  empty: "Everyone left.",
  disconnectedByUser: "Someone disconnected me.",
  connectionLost: "Lost the voice connection.",
  channelGone: "The voice channel was deleted.",
  soundsGone: "Its sounds were deleted.",
};

/**
 * The live card names at most this many sounds per list ("… and N more"). Keeps it short, and
 * far from Discord's 4000-character limit for a message's text (see the size test). The final
 * summary lists every sound.
 */
export const LIVE_LIST_LIMIT = 5;

function capped(items: string[]): string {
  if (items.length <= LIVE_LIST_LIMIT) return items.join(", ");
  return `${items.slice(0, LIVE_LIST_LIMIT).join(", ")} and ${items.length - LIVE_LIST_LIMIT} more`;
}

const ts = (ms: number, style: "R" | "t" = "R") => `<t:${Math.floor(ms / 1000)}:${style}>`;

/** Names as the card shows them: with icons, or plain when everything is Common. */
type Label = (soundId: string) => string;

function counts(state: SessionState, label: Label): SoundCount[] {
  return Object.entries(state.plays).map(([soundId, count]) => ({
    soundId,
    name: label(soundId),
    count,
  }));
}

function soundList(state: SessionState, label: Label): string {
  return capped(state.settings.soundIds.map(label));
}

function playedLine(state: SessionState, label: Label): string {
  const sorted = sortCounts(counts(state, label));
  if (sorted.length === 0) return "Nothing yet. Stay alert.";
  return `Played: ${capped(sorted.map((entry) => `${entry.name} (${times(entry.count)})`))}`;
}

/** The rarest play so far, as recorded when it played (older entries without a tier: Common). */
function rarestPlay(state: SessionState): { soundId: string; rarity: Rarity } | null {
  let best: { soundId: string; rarity: Rarity } | null = null;
  for (const entry of state.log) {
    if (entry.type !== "play") continue;
    const rarity = entry.rarity ?? "common";
    // Strictly rarer: on a tie the first drop of that tier stays.
    if (!best || rarityRank(rarity) > rarityRank(best.rarity)) {
      best = { soundId: entry.soundId, rarity };
    }
  }
  return best;
}

/** When the session last came back from a restart, unless a pause/resume/move happened since. */
function lastRestart(state: SessionState): number | null {
  for (let i = state.log.length - 1; i >= 0; i--) {
    const entry = state.log[i]!;
    if (entry.type === "restore") return entry.at;
    if (entry.type === "pause" || entry.type === "resume" || entry.type === "move") return null;
  }
  return null;
}

export function sessionView(
  state: SessionState,
  library: ReadonlyMap<string, ViewSound>,
  icon: IconFor,
  now: number,
): SessionView {
  const sound = (id: string) => library.get(id) ?? DELETED;
  const rarest = rarestPlay(state);
  // Icons only once anything on the card is above Common; then Common gets its icon too, so
  // no name looks like it's missing one.
  const shown = [...state.settings.soundIds, ...Object.keys(state.plays)];
  const withIcons =
    shown.some((id) => sound(id).rarity !== "common") ||
    (rarest !== null && rarest.rarity !== "common");
  const label: Label = (id) => (withIcons ? `${icon(sound(id).rarity)} ` : "") + sound(id).name;
  const plain: Label = (id) => sound(id).name;
  const always = { rarest: rarest?.rarity ?? null };

  if (state.status === "ended") {
    const lines: string[] = [];
    const sorted = sortCounts(counts(state, label));
    if (sorted.length === 1) lines.push(`Played ${times(sorted[0]!.count)}.`);
    if (sorted.length > 1) {
      lines.push(...sorted.map((entry) => `${entry.name}: ${times(entry.count)}`));
    }
    if (rarest && rarest.rarity !== "common") {
      lines.push(`Rarest drop: ${icon(rarest.rarity)} ${sound(rarest.soundId).name}`);
    }
    lines.push(
      `${state.endReason ? END_REASONS[state.endReason] : "Ended."} Started ${ts(state.startedAt, "t")}.`,
    );
    return {
      tone: "ended",
      // The title stays a faithful copy of the video titles: no icons.
      title: summaryTitle(listenedMs(state, now), counts(state, plain)),
      lines,
      controls: false,
      ...always,
    };
  }

  const where = `In <#${state.channelId}> · running since ${ts(state.startedAt)}`;
  const sounds = `Sounds: ${soundList(state, label)}`;

  if (state.status === "suspended") {
    return {
      tone: "dormant",
      title: "💤 Restarting…",
      lines: [where, sounds, playedLine(state, label), "Back in a moment."],
      // The bot is going down; the button returns when the next boot rewrites the card.
      controls: false,
      ...always,
    };
  }

  if (state.status === "active") {
    const lines = [where, sounds, playedLine(state, label)];
    const resumedAt = lastRestart(state);
    if (resumedAt !== null) lines.push(`Resumed after a restart ${ts(resumedAt)}.`);
    return { tone: "active", title: "🕵️ Agent activated", lines, controls: true, ...always };
  }

  // Paused: dormant. The grace period began at the last pause, or at the start if it began empty
  // (that pause isn't logged: nothing was interrupted).
  const pausedAt =
    [...state.log].reverse().find((entry) => entry.type === "pause")?.at ?? state.startedAt;
  const leaving = `Nobody's listening. Leaving ${ts(pausedAt + EMPTY_GRACE_MS)} unless someone joins.`;
  return {
    tone: "dormant",
    title: "💤 Agent dormant",
    lines: [where, sounds, playedLine(state, label), leaving],
    controls: true,
    ...always,
  };
}
