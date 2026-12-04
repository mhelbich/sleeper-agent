import type { Rarity } from "./rarity.js";
import type { SessionState } from "./session.js";
import { sortCounts } from "./summary.js";
import { DELETED } from "./view.js";
import type { ViewSound } from "./view.js";

// The summary's timeline image as plain data (docs/adr/0007): when each sound played, and when
// nobody was listening. Times are offsets from the session's start. Drawing it (SVG, colours,
// fonts) happens outside the core.

export interface TimelinePlay {
  atMs: number;
  /** As recorded when it played; entries from before tiers count as Common. */
  rarity: Rarity;
}

export interface TimelineLane {
  /** Raw display name: the image isn't Markdown, so it isn't escaped here. */
  name: string;
  plays: TimelinePlay[];
}

/** A stretch nobody was listening: paused, restarting, or down after a crash. */
export interface TimelineGap {
  fromMs: number;
  toMs: number;
}

export interface TimelineModel {
  /** Axis length: up to the end of the last listening stretch, never shorter than MIN_AXIS_MS. */
  durationMs: number;
  /** One per sound that played, ordered like the summary's counts. */
  lanes: TimelineLane[];
  gaps: TimelineGap[];
}

/** A play just before the end would otherwise leave an axis of (almost) zero length. */
export const MIN_AXIS_MS = 60_000;

interface Stretch {
  from: number;
  to: number;
}

/**
 * When someone was listening, from the log. Gaps are the holes between these stretches, so a
 * pause, a clean restart and a crash all come out the same way.
 */
function listeningStretches(state: SessionState): Stretch[] {
  const stretches: Stretch[] = [];
  let since: number | null = null;
  const close = (at: number) => {
    if (since !== null && at > since) stretches.push({ from: since, to: at });
    since = null;
  };

  for (const entry of state.log) {
    switch (entry.type) {
      case "start":
        since = entry.at;
        break;
      case "resume":
        // A resume without a pause before it: the session started with nobody there, so the
        // stretch since the start wasn't listening (nothing can have played in it).
        since = entry.at;
        break;
      case "pause":
      case "suspend":
      case "end":
        close(entry.at);
        break;
      case "restore":
        // After a crash the stretch ends at the last write; an older entry without downSince
        // can't tell, so the stretch just carries on through the downtime.
        if (entry.downSince !== undefined) close(entry.downSince);
        since ??= entry.at;
        break;
      case "play":
      case "move":
      case "settings":
        break;
    }
  }
  return stretches;
}

/** The timeline of an ended session; null while it runs or when nothing played. */
export function timelineModel(
  state: SessionState,
  library: ReadonlyMap<string, ViewSound>,
): TimelineModel | null {
  if (state.status !== "ended") return null;
  const plays = state.log.filter((entry) => entry.type === "play");
  if (plays.length === 0) return null;

  const start = state.startedAt;
  const stretches = listeningStretches(state);
  // A trailing gap (the grace period before "Everyone left", downtime before a boot-time end)
  // isn't drawn: the axis ends where the last listening stretch did.
  const end = Math.max(stretches.at(-1)?.to ?? start, plays.at(-1)!.at);

  const gaps: TimelineGap[] = [];
  let cursor = start;
  for (const stretch of stretches) {
    if (stretch.from > cursor) gaps.push({ fromMs: cursor - start, toMs: stretch.from - start });
    cursor = stretch.to;
  }

  const bySound = new Map<string, TimelinePlay[]>();
  for (const play of plays) {
    const list = bySound.get(play.soundId) ?? [];
    list.push({ atMs: play.at - start, rarity: play.rarity ?? "common" });
    bySound.set(play.soundId, list);
  }
  const name = (soundId: string) => (library.get(soundId) ?? DELETED).name;
  const lanes = sortCounts(
    [...bySound].map(([soundId, list]) => ({ soundId, name: name(soundId), count: list.length })),
  ).map((entry) => ({ name: entry.name, plays: bySound.get(entry.soundId)! }));

  return { durationMs: Math.max(end - start, MIN_AXIS_MS), lanes, gaps };
}
