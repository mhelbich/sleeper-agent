import { describe, expect, it } from "vitest";
import type { Rarity } from "./rarity.js";
import { seededRandom } from "./random.js";
import { reduce, startSession } from "./session.js";
import type { SessionEvent, SessionState } from "./session.js";
import { MIN_AXIS_MS, timelineModel } from "./timeline.js";
import type { ViewSound } from "./view.js";

const MINUTE = 60_000;
const T0 = 1_700_000_000_000;
const at = (minutes: number) => T0 + minutes * MINUTE;

const library = new Map<string, ViewSound>([
  ["boom", { name: "Vine Boom", rarity: "common" }],
  ["bruh", { name: "bruh <💀>", rarity: "rare" }],
]);

/** Starts a session at T0 and applies the events. Plays pick a sound by a one-sound session. */
function session(humans: number, ...events: SessionEvent[]): SessionState {
  const deps = { random: seededRandom(1) };
  let { state } = startSession(
    {
      type: "start",
      now: T0,
      guildId: "g",
      channelId: "vc",
      settings: { soundIds: ["boom", "bruh"], interval: { minMs: MINUTE, maxMs: 2 * MINUTE } },
      humans,
    },
    deps,
  );
  for (const event of events) ({ state } = reduce(state, event, deps));
  return state;
}

/** A play; which sound is random, so tests that care about lanes set them with withPlays. */
function play(minutes: number): SessionEvent {
  return { type: "playDue", now: at(minutes), rarities: new Map() };
}

/** Rewrites the play entries to these sounds and tiers, in order; undefined: no tier recorded. */
function withPlays(state: SessionState, plays: [string, Rarity | undefined][]): SessionState {
  let i = 0;
  const log = state.log.map((entry) => {
    if (entry.type !== "play") return entry;
    const [soundId, rarity] = plays[i++]!;
    return rarity === undefined
      ? { at: entry.at, type: "play" as const, soundId }
      : { ...entry, soundId, rarity };
  });
  return { ...state, log };
}

const end = (minutes: number): SessionEvent => ({ type: "deactivate", now: at(minutes) });

describe("timelineModel", () => {
  it("is null while the session runs and when nothing played", () => {
    expect(timelineModel(session(1, play(5)), library)).toBeNull();
    expect(timelineModel(session(1, end(30)), library)).toBeNull();
  });

  it("puts each sound on a lane, most played first, with offsets from the start", () => {
    const state = withPlays(session(1, play(5), play(10), play(20), end(30)), [
      ["bruh", "rare"],
      ["boom", "common"],
      ["boom", "common"],
    ]);
    expect(timelineModel(state, library)).toEqual({
      durationMs: 30 * MINUTE,
      lanes: [
        {
          name: "Vine Boom",
          plays: [
            { atMs: 10 * MINUTE, rarity: "common" },
            { atMs: 20 * MINUTE, rarity: "common" },
          ],
        },
        // Raw name: the image isn't Markdown.
        { name: "bruh <💀>", plays: [{ atMs: 5 * MINUTE, rarity: "rare" }] },
      ],
      gaps: [],
    });
  });

  it("counts plays recorded before tiers as Common and labels deleted sounds", () => {
    const state = withPlays(session(1, play(5), end(10)), [["gone", undefined]]);
    expect(timelineModel(state, library)!.lanes).toEqual([
      { name: "a deleted sound", plays: [{ atMs: 5 * MINUTE, rarity: "common" }] },
    ]);
  });

  it("marks a pause as a gap", () => {
    const state = session(
      1,
      play(5),
      { type: "humansChanged", now: at(10), humans: 0 },
      { type: "humansChanged", now: at(13), humans: 1 },
      play(20),
      end(30),
    );
    const model = timelineModel(state, library)!;
    expect(model.gaps).toEqual([{ fromMs: 10 * MINUTE, toMs: 13 * MINUTE }]);
    expect(model.durationMs).toBe(30 * MINUTE);
  });

  it("marks a start with nobody there as a gap from 0:00", () => {
    const state = session(0, { type: "humansChanged", now: at(2), humans: 1 }, play(5), end(10));
    expect(timelineModel(state, library)!.gaps).toEqual([{ fromMs: 0, toMs: 2 * MINUTE }]);
  });

  it("marks a clean restart as a gap", () => {
    const state = session(
      1,
      play(5),
      { type: "suspend", now: at(10) },
      { type: "restore", now: at(12), lastSeenAt: at(10), humans: 1, missingSoundIds: [] },
      play(15),
      end(20),
    );
    expect(timelineModel(state, library)!.gaps).toEqual([
      { fromMs: 10 * MINUTE, toMs: 12 * MINUTE },
    ]);
  });

  it("marks a crash's downtime from the last write on", () => {
    const state = session(
      1,
      play(5),
      // No suspend: the bot died; the row was last written at 5 min (the play).
      { type: "restore", now: at(40), lastSeenAt: at(5), humans: 1, missingSoundIds: [] },
      play(45),
      end(50),
    );
    expect(timelineModel(state, library)!.gaps).toEqual([
      { fromMs: 5 * MINUTE, toMs: 40 * MINUTE },
    ]);
  });

  it("merges a pause that ran into a crash into one gap", () => {
    const state = session(
      1,
      play(5),
      { type: "humansChanged", now: at(8), humans: 0 },
      { type: "restore", now: at(40), lastSeenAt: at(8), humans: 1, missingSoundIds: [] },
      play(45),
      end(50),
    );
    expect(timelineModel(state, library)!.gaps).toEqual([
      { fromMs: 8 * MINUTE, toMs: 40 * MINUTE },
    ]);
  });

  it("carries on through a crash logged before downSince existed", () => {
    const crashed = session(
      1,
      play(5),
      { type: "restore", now: at(40), lastSeenAt: at(5), humans: 1, missingSoundIds: [] },
      play(45),
      end(50),
    );
    const old = {
      ...crashed,
      log: crashed.log.map((entry) =>
        entry.type === "restore" ? { at: entry.at, type: "restore" as const } : entry,
      ),
    };
    expect(timelineModel(old, library)!.gaps).toEqual([]);
  });

  it("trims the grace period before everyone-left off the end", () => {
    const state = session(
      1,
      play(5),
      { type: "humansChanged", now: at(10), humans: 0 },
      { type: "graceExpired", now: at(15) },
    );
    const model = timelineModel(state, library)!;
    expect(model.durationMs).toBe(10 * MINUTE);
    expect(model.gaps).toEqual([]);
  });

  it("trims a crash's downtime when the session closes on boot", () => {
    const state = session(1, play(5), {
      type: "restore",
      now: at(90),
      lastSeenAt: at(5),
      humans: 0,
      missingSoundIds: [],
      channelGone: true,
    });
    const model = timelineModel(state, library)!;
    expect(model.durationMs).toBe(5 * MINUTE);
    expect(model.gaps).toEqual([]);
  });

  it("never makes an axis shorter than a minute", () => {
    const state = session(1, play(0.1), end(0.2));
    expect(timelineModel(state, library)!.durationMs).toBe(MIN_AXIS_MS);
  });
});
