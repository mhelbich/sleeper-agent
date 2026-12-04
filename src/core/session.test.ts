import { describe, expect, it } from "vitest";
import { seededRandom } from "./random.js";
import { EMPTY_GRACE_MS, listenedMs, reduce, settingsVersion, startSession } from "./session.js";
import type { Effect, SessionEvent, SessionState } from "./session.js";

const MINUTE = 60_000;
const settings = {
  soundIds: ["boom", "bruh"],
  interval: { minMs: 2 * MINUTE, maxMs: 45 * MINUTE },
};
const deps = () => ({ random: seededRandom(1) });
const types = (effects: Effect[]) => effects.map((effect) => effect.type);

function started(humans = 2, now = 0) {
  return startSession(
    { type: "start", now, guildId: "g", channelId: "vc1", settings, humans },
    deps(),
  );
}

/** Applies events in order; returns the final state and the last transition's effects. */
function run(state: SessionState, ...events: SessionEvent[]) {
  const d = deps();
  let effects: Effect[] = [];
  for (const event of events) ({ state, effects } = reduce(state, event, d));
  return { state, effects };
}

describe("startSession", () => {
  it("joins, schedules a play and posts the message when someone is listening", () => {
    const { state, effects } = started();
    expect(state.status).toBe("active");
    expect(types(effects)).toEqual(["join", "schedulePlay", "updateMessage", "persist"]);
    const schedule = effects.find((effect) => effect.type === "schedulePlay")!;
    expect(schedule.delayMs).toBeGreaterThanOrEqual(2 * MINUTE);
    expect(schedule.delayMs).toBeLessThanOrEqual(45 * MINUTE);
  });

  it("starts paused with the grace timer when nobody is there", () => {
    const { state, effects } = started(0);
    expect(state.status).toBe("paused");
    expect(types(effects)).toContain("scheduleGrace");
    expect(types(effects)).not.toContain("schedulePlay");
  });
});

describe("playing", () => {
  it("plays one of the session's sounds, counts it and schedules the next", () => {
    const { state, effects } = run(started().state, {
      type: "playDue",
      now: 10 * MINUTE,
      rarities: new Map(),
    });
    const play = effects.find((effect) => effect.type === "play")!;
    expect(settings.soundIds).toContain(play.soundId);
    expect(state.plays[play.soundId]).toBe(1);
    expect(state.log.at(-1)).toEqual({
      at: 10 * MINUTE,
      type: "play",
      soundId: play.soundId,
      rarity: "common",
    });
    expect(types(effects)).toEqual(["play", "schedulePlay", "updateMessage", "persist"]);
  });

  it("records the tier a sound had when it played", () => {
    const { state } = run(started().state, {
      type: "playDue",
      now: MINUTE,
      rarities: new Map([
        ["boom", "mythic"],
        ["bruh", "mythic"],
      ]),
    });
    expect(state.log.at(-1)).toMatchObject({ type: "play", rarity: "mythic" });
  });

  it("takes back a play the shell couldn't carry out", () => {
    const played = run(started().state, { type: "playDue", now: 10 * MINUTE, rarities: new Map() });
    const play = played.effects.find((effect) => effect.type === "play")!;
    expect(play.at).toBe(10 * MINUTE);

    const { state, effects } = run(played.state, {
      type: "playFailed",
      now: 10 * MINUTE + 5_000,
      soundId: play.soundId,
      playedAt: play.at,
    });
    expect(state.plays).toEqual({});
    expect(state.log.some((entry) => entry.type === "play")).toBe(false);
    expect(types(effects)).toEqual(["updateMessage", "persist"]);
  });

  it("takes back only the failed play of a sound that played before", () => {
    const first = run(started().state, { type: "playDue", now: MINUTE, rarities: new Map() });
    const soundId = first.effects.find((effect) => effect.type === "play")!.soundId;
    // Same sound again: the only session sound left.
    const only = { ...first.state, settings: { ...settings, soundIds: [soundId] } };
    const { state } = run(
      only,
      { type: "playDue", now: 5 * MINUTE, rarities: new Map() },
      { type: "playFailed", now: 5 * MINUTE + 1, soundId, playedAt: 5 * MINUTE },
    );
    expect(state.plays[soundId]).toBe(1);
    expect(state.log.filter((entry) => entry.type === "play")).toEqual([
      { at: MINUTE, type: "play", soundId, rarity: "common" },
    ]);
  });

  it("ignores a failed play it has no entry for", () => {
    const { state, effects } = run(started().state, {
      type: "playFailed",
      now: MINUTE,
      soundId: "boom",
      playedAt: 0,
    });
    expect(state).toEqual(started().state);
    expect(effects).toEqual([]);
  });

  it("only persists a failed play once suspended (the restart card stays)", () => {
    const played = run(started().state, { type: "playDue", now: MINUTE, rarities: new Map() });
    const play = played.effects.find((effect) => effect.type === "play")!;
    const { effects } = run(
      played.state,
      { type: "suspend", now: MINUTE + 1 },
      { type: "playFailed", now: MINUTE + 2, soundId: play.soundId, playedAt: play.at },
    );
    expect(types(effects)).toEqual(["persist"]);
  });

  it("ignores a stale timer after a pause", () => {
    const { state, effects } = run(
      started().state,
      { type: "humansChanged", now: MINUTE, humans: 0 },
      { type: "playDue", now: 2 * MINUTE, rarities: new Map() },
    );
    expect(effects).toEqual([]);
    expect(state.plays).toEqual({});
  });
});

describe("presence", () => {
  it("pauses when the last human leaves and resumes when someone joins", () => {
    const paused = run(started().state, { type: "humansChanged", now: 10 * MINUTE, humans: 0 });
    expect(paused.state.status).toBe("paused");
    expect(types(paused.effects)).toEqual([
      "cancelPlay",
      "scheduleGrace",
      "updateMessage",
      "persist",
    ]);
    expect(paused.effects).toContainEqual({ type: "scheduleGrace", delayMs: EMPTY_GRACE_MS });

    const resumed = run(paused.state, { type: "humansChanged", now: 12 * MINUTE, humans: 1 });
    expect(resumed.state.status).toBe("active");
    expect(types(resumed.effects)).toEqual([
      "cancelGrace",
      "schedulePlay",
      "updateMessage",
      "persist",
    ]);
  });

  it("does nothing when the count changes but stays above zero", () => {
    expect(run(started().state, { type: "humansChanged", now: MINUTE, humans: 5 }).effects).toEqual(
      [],
    );
  });

  it("leaves with a summary when the grace period runs out", () => {
    const { state, effects } = run(
      started().state,
      { type: "humansChanged", now: 10 * MINUTE, humans: 0 },
      { type: "graceExpired", now: 15 * MINUTE },
    );
    expect(state.status).toBe("ended");
    expect(state.endReason).toBe("empty");
    expect(types(effects)).toEqual([
      "cancelPlay",
      "cancelGrace",
      "leave",
      "updateMessage",
      "persist",
    ]);
  });

  it("ignores a grace timer that fires after someone came back", () => {
    const { state } = run(
      started().state,
      { type: "humansChanged", now: MINUTE, humans: 0 },
      { type: "humansChanged", now: 2 * MINUTE, humans: 1 },
      { type: "graceExpired", now: 6 * MINUTE },
    );
    expect(state.status).toBe("active");
  });
});

describe("listening time", () => {
  it("counts only time someone was listening", () => {
    const { state } = run(
      started().state,
      { type: "humansChanged", now: 10 * MINUTE, humans: 0 }, // 10 min listened
      { type: "humansChanged", now: 14 * MINUTE, humans: 1 }, // 4 min paused
      { type: "deactivate", now: 20 * MINUTE }, // 6 min listened
    );
    expect(state.listenedMs).toBe(16 * MINUTE);
  });

  it("includes the current stretch while active", () => {
    expect(listenedMs(started(2, 0).state, 7 * MINUTE)).toBe(7 * MINUTE);
  });
});

describe("ending", () => {
  it.each([
    ["deactivate", "deactivated", true],
    ["disconnectedByUser", "disconnectedByUser", false],
    ["connectionLost", "connectionLost", false],
    ["channelGone", "channelGone", false],
  ] as const)("%s ends the session (leaves: %s)", (type, reason, leaves) => {
    const { state, effects } = run(started().state, { type, now: MINUTE });
    expect(state.status).toBe("ended");
    expect(state.endReason).toBe(reason);
    expect(types(effects).includes("leave")).toBe(leaves);
  });

  it("deactivating while paused cancels the grace timer", () => {
    const { effects } = run(
      started().state,
      { type: "humansChanged", now: MINUTE, humans: 0 },
      { type: "deactivate", now: 2 * MINUTE },
    );
    expect(types(effects)).toContain("cancelGrace");
  });

  it("ignores everything once ended", () => {
    const ended = run(started().state, { type: "deactivate", now: MINUTE }).state;
    expect(run(ended, { type: "playDue", now: 2 * MINUTE, rarities: new Map() }).effects).toEqual(
      [],
    );
    expect(run(ended, { type: "humansChanged", now: 2 * MINUTE, humans: 3 }).effects).toEqual([]);
  });
});

describe("moving", () => {
  it("follows the bot to the new channel", () => {
    const { state, effects } = run(started().state, {
      type: "moved",
      now: MINUTE,
      channelId: "vc2",
      humans: 3,
    });
    expect(state.channelId).toBe("vc2");
    expect(state.messageChannelId).toBe("vc1");
    expect(state.status).toBe("active");
    expect(state.log.at(-1)).toEqual({ at: MINUTE, type: "move", channelId: "vc2" });
    expect(types(effects)).toEqual(["updateMessage", "persist"]);
  });

  it("ignores a move to the channel it's already in (its own join echoing back)", () => {
    const { state, effects } = run(started().state, {
      type: "moved",
      now: MINUTE,
      channelId: "vc1",
      humans: 3,
    });
    expect(state).toEqual(started().state);
    expect(effects).toEqual([]);
  });

  it("ends up where the bot is after moving away and straight back", () => {
    const { state } = run(
      started().state,
      { type: "moved", now: MINUTE, channelId: "vc2", humans: 1 },
      { type: "moved", now: MINUTE + 1, channelId: "vc1", humans: 1 },
    );
    expect(state.channelId).toBe("vc1");
  });

  it("pauses when moved into an empty channel", () => {
    const { state, effects } = run(started().state, {
      type: "moved",
      now: MINUTE,
      channelId: "vc2",
      humans: 0,
    });
    expect(state.status).toBe("paused");
    expect(types(effects)).toContain("scheduleGrace");
  });
});

describe("settings changes", () => {
  it("swaps the settings and redraws the delay", () => {
    const newSettings = { soundIds: ["taco"], interval: { minMs: MINUTE, maxMs: MINUTE } };
    const { state, effects } = run(started().state, {
      type: "settingsChanged",
      now: MINUTE,
      settings: newSettings,
    });
    expect(state.settings).toEqual(newSettings);
    expect(state.log.at(-1)).toEqual({ at: MINUTE, type: "settings" });
    expect(effects).toEqual([
      { type: "cancelPlay" },
      { type: "schedulePlay", delayMs: MINUTE },
      { type: "updateMessage" },
      { type: "persist" },
    ]);
  });

  it("keeps the pending delay when only the sounds change", () => {
    const { state, effects } = run(started().state, {
      type: "settingsChanged",
      now: MINUTE,
      settings: { ...settings, soundIds: ["taco"] },
    });
    expect(state.settings.soundIds).toEqual(["taco"]);
    expect(types(effects)).toEqual(["updateMessage", "persist"]);
  });

  it("ignores a save without changes, in any order", () => {
    const before = started().state;
    const { state, effects } = run(before, {
      type: "settingsChanged",
      now: MINUTE,
      settings: { ...settings, soundIds: ["bruh", "boom"] },
    });
    expect(state).toBe(before);
    expect(effects).toEqual([]);
  });

  it("doesn't schedule while paused; the new interval applies on resume", () => {
    const interval = { minMs: MINUTE, maxMs: MINUTE };
    const paused = run(started().state, { type: "humansChanged", now: MINUTE, humans: 0 });
    const changed = run(paused.state, {
      type: "settingsChanged",
      now: 2 * MINUTE,
      settings: { ...settings, interval },
    });
    expect(types(changed.effects)).toEqual(["updateMessage", "persist"]);
    const resumed = run(changed.state, { type: "humansChanged", now: 3 * MINUTE, humans: 1 });
    expect(resumed.effects).toContainEqual({ type: "schedulePlay", delayMs: MINUTE });
  });

  it("counts real changes as versions", () => {
    const start = started().state;
    expect(settingsVersion(start)).toBe(0);
    const same = run(start, { type: "settingsChanged", now: MINUTE, settings });
    expect(settingsVersion(same.state)).toBe(0);
    const changed = run(start, {
      type: "settingsChanged",
      now: MINUTE,
      settings: { ...settings, soundIds: ["taco"] },
    });
    expect(settingsVersion(changed.state)).toBe(1);
  });
});

describe("restart", () => {
  it("banks listening time on a clean shutdown and resumes after boot", () => {
    const suspended = run(started().state, { type: "suspend", now: 30 * MINUTE });
    expect(suspended.state.status).toBe("suspended");
    expect(suspended.state.listenedMs).toBe(30 * MINUTE);
    expect(types(suspended.effects)).toEqual([
      "cancelPlay",
      "cancelGrace",
      "updateMessage",
      "persist",
    ]);

    // Down for 10 minutes; that time isn't counted.
    const restored = run(suspended.state, {
      type: "restore",
      now: 40 * MINUTE,
      lastSeenAt: 30 * MINUTE,
      humans: 2,
      missingSoundIds: [],
    });
    expect(restored.state.status).toBe("active");
    expect(types(restored.effects)).toEqual(["join", "schedulePlay", "updateMessage", "persist"]);
    expect(listenedMs(restored.state, 45 * MINUTE)).toBe(35 * MINUTE);
  });

  it("after a crash, counts listening time up to the last write only", () => {
    // The row still says active, last written at 20 min; the bot died, came back at 50.
    const { state } = run(started().state, {
      type: "restore",
      now: 50 * MINUTE,
      lastSeenAt: 20 * MINUTE,
      humans: 1,
      missingSoundIds: [],
    });
    expect(listenedMs(state, 50 * MINUTE)).toBe(20 * MINUTE);
    // The timeline marks the downtime from the last write on.
    expect(state.log.at(-1)).toEqual({ at: 50 * MINUTE, type: "restore", downSince: 20 * MINUTE });
  });

  it("logs no downSince after a clean shutdown (the suspend entry marks it)", () => {
    const { state } = run(
      started().state,
      { type: "suspend", now: 30 * MINUTE },
      {
        type: "restore",
        now: 40 * MINUTE,
        lastSeenAt: 30 * MINUTE,
        humans: 1,
        missingSoundIds: [],
      },
    );
    expect(state.log.at(-1)).toEqual({ at: 40 * MINUTE, type: "restore" });
  });

  it("closes when the channel was deleted while it was down, without counting the downtime", () => {
    const { state, effects } = run(started().state, {
      type: "restore",
      now: 50 * MINUTE,
      lastSeenAt: 20 * MINUTE,
      humans: 0,
      missingSoundIds: [],
      channelGone: true,
    });
    expect(state.status).toBe("ended");
    expect(state.endReason).toBe("channelGone");
    expect(listenedMs(state, 60 * MINUTE)).toBe(20 * MINUTE);
    expect(types(effects)).not.toContain("join");
    expect(types(effects)).not.toContain("leave");
  });

  it("closes with a summary when the channel is empty on boot", () => {
    const { state, effects } = run(started().state, {
      type: "restore",
      now: 50 * MINUTE,
      lastSeenAt: 20 * MINUTE,
      humans: 0,
      missingSoundIds: [],
    });
    expect(state.status).toBe("ended");
    expect(state.endReason).toBe("empty");
    expect(types(effects)).not.toContain("join");
  });

  it("drops sounds deleted while it was down", () => {
    const { state } = run(started().state, {
      type: "restore",
      now: 50 * MINUTE,
      lastSeenAt: 20 * MINUTE,
      humans: 1,
      missingSoundIds: ["bruh"],
    });
    expect(state.status).toBe("active");
    expect(state.settings.soundIds).toEqual(["boom"]);
    expect(state.log.at(-1)).toEqual({ at: 50 * MINUTE, type: "settings" });
  });

  it("ends without rejoining when all its sounds were deleted while it was down", () => {
    const { state, effects } = run(started().state, {
      type: "restore",
      now: 50 * MINUTE,
      lastSeenAt: 20 * MINUTE,
      humans: 1,
      missingSoundIds: ["boom", "bruh"],
    });
    expect(state.status).toBe("ended");
    expect(state.endReason).toBe("soundsGone");
    expect(listenedMs(state, 50 * MINUTE)).toBe(20 * MINUTE);
    expect(types(effects)).not.toContain("join");
  });
});

describe("library changes", () => {
  it("redraws the card and changes nothing else", () => {
    const before = started().state;
    const { state, effects } = run(before, { type: "libraryChanged", now: MINUTE });
    expect(state).toBe(before);
    expect(effects).toEqual([{ type: "updateMessage" }]);
  });

  it("leaves a suspended session's card alone", () => {
    const suspended = run(started().state, { type: "suspend", now: MINUTE }).state;
    expect(run(suspended, { type: "libraryChanged", now: 2 * MINUTE }).effects).toEqual([]);
  });
});

describe("deleted sounds", () => {
  it("removes a deleted sound and keeps the pending delay", () => {
    const { state, effects } = run(started().state, {
      type: "soundsDeleted",
      now: MINUTE,
      soundIds: ["bruh"],
    });
    expect(state.settings.soundIds).toEqual(["boom"]);
    expect(state.log.at(-1)).toEqual({ at: MINUTE, type: "settings" });
    expect(settingsVersion(state)).toBe(1);
    expect(types(effects)).toEqual(["updateMessage", "persist"]);
  });

  it("ignores sounds the session doesn't use", () => {
    const before = started().state;
    const { state, effects } = run(before, { type: "soundsDeleted", now: MINUTE, soundIds: ["x"] });
    expect(state).toBe(before);
    expect(effects).toEqual([]);
  });

  it("ends and leaves when its last sound is deleted", () => {
    const { state, effects } = run(
      started().state,
      { type: "soundsDeleted", now: MINUTE, soundIds: ["bruh"] },
      { type: "soundsDeleted", now: 2 * MINUTE, soundIds: ["boom"] },
    );
    expect(state.status).toBe("ended");
    expect(state.endReason).toBe("soundsGone");
    expect(types(effects)).toEqual([
      "cancelPlay",
      "cancelGrace",
      "leave",
      "updateMessage",
      "persist",
    ]);
  });
});
