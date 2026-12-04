import { describe, expect, it } from "vitest";
import { seededRandom } from "./random.js";
import { EMPTY_GRACE_MS, reduce, startSession } from "./session.js";
import type { SessionEvent, SessionState } from "./session.js";
import type { Rarity } from "./rarity.js";
import { sessionView } from "./view.js";
import type { ViewSound } from "./view.js";

const MINUTE = 60_000;
const T0 = 1_700_000_000_000;
const names = new Map([
  ["boom", "Vine Boom"],
  ["bruh", "Bruh"],
]);
const deps = { random: () => 0 };

/** Names → the view's library; every sound Common unless given a tier. */
function lib(
  sounds: Map<string, string>,
  rarities: Record<string, Rarity> = {},
): Map<string, ViewSound> {
  return new Map([...sounds].map(([id, name]) => [id, { name, rarity: rarities[id] ?? "common" }]));
}
const icon = (rarity: Rarity) => `[${rarity}]`;

function start(soundIds = ["boom", "bruh"]) {
  return startSession(
    {
      type: "start",
      now: T0,
      guildId: "g",
      channelId: "vc1",
      settings: { soundIds, interval: { minMs: MINUTE, maxMs: 2 * MINUTE } },
      humans: 1,
    },
    deps,
  ).state;
}

function apply(state: SessionState, ...events: SessionEvent[]) {
  for (const event of events) state = reduce(state, event, deps).state;
  return state;
}

describe("sessionView", () => {
  it("shows an active session without revealing the next play", () => {
    const view = sessionView(start(), lib(names), icon, T0 + MINUTE);
    expect(view).toEqual({
      tone: "active",
      title: "🕵️ Agent activated",
      lines: [
        `In <#vc1> · running since <t:${T0 / 1000}:R>`,
        "Sounds: Vine Boom, Bruh",
        "Nothing yet. Stay alert.",
      ],
      controls: true,
      rarest: null,
    });
  });

  it("counts plays, most played first", () => {
    const random = seededRandom(3);
    let state = start();
    for (let i = 1; i <= 6; i++) {
      state = reduce(
        state,
        { type: "playDue", now: T0 + i * MINUTE, rarities: new Map() },
        { random },
      ).state;
    }
    const played = sessionView(state, lib(names), icon, T0 + 7 * MINUTE).lines[2]!;
    expect(played).toMatch(
      /^Played: (Vine Boom|Bruh) \(\d times?\), (Vine Boom|Bruh) \(\d times?\)$/,
    );
  });

  it("says when a dormant session will leave", () => {
    const state = apply(start(), { type: "humansChanged", now: T0 + 3 * MINUTE, humans: 0 });
    const view = sessionView(state, lib(names), icon, T0 + 4 * MINUTE);
    expect(view.tone).toBe("dormant");
    expect(view.lines.at(-1)).toBe(
      `Nobody's listening. Leaving <t:${(T0 + 3 * MINUTE + EMPTY_GRACE_MS) / 1000}:R> unless someone joins.`,
    );
  });

  it("says when a session started in an empty channel will leave", () => {
    const empty = startSession(
      {
        type: "start",
        now: T0,
        guildId: "g",
        channelId: "vc1",
        settings: { soundIds: ["boom"], interval: { minMs: MINUTE, maxMs: 2 * MINUTE } },
        humans: 0,
      },
      deps,
    ).state;
    expect(sessionView(empty, lib(names), icon, T0 + MINUTE).lines.at(-1)).toBe(
      `Nobody's listening. Leaving <t:${(T0 + EMPTY_GRACE_MS) / 1000}:R> unless someone joins.`,
    );
  });

  it("turns into the summary when ended", () => {
    const state = apply(
      start(["boom"]),
      { type: "playDue", now: T0 + MINUTE, rarities: new Map() },
      { type: "playDue", now: T0 + 2 * MINUTE, rarities: new Map() },
      { type: "deactivate", now: T0 + 3 * MINUTE },
    );
    expect(sessionView(state, lib(names), icon, T0 + 99 * MINUTE)).toEqual({
      tone: "ended",
      title: "3m of silence occasionally broken by Vine Boom",
      lines: ["Played 2 times.", `Deactivated. Started <t:${T0 / 1000}:t>.`],
      controls: false,
      rarest: "common",
    });
  });

  it("lists each sound in the summary when several played, and copes with deleted ones", () => {
    const state: SessionState = {
      ...apply(start(), { type: "deactivate", now: T0 + 5 * MINUTE }),
      plays: { boom: 3, gone: 1 },
    };
    const view = sessionView(state, lib(names), icon, T0 + 5 * MINUTE);
    expect(view.title).toBe("5m of silence occasionally broken by Vine Boom and a deleted sound");
    expect(view.lines).toEqual([
      "Vine Boom: 3 times",
      "a deleted sound: 1 time",
      `Deactivated. Started <t:${T0 / 1000}:t>.`,
    ]);
  });
});

describe("message size", () => {
  // Discord caps the text of a Components V2 message at 4000 characters. Worst case: a full
  // library (25 sounds), 32-character names whose Markdown escaping doubles them, all played
  // many times, in every state.
  const DISCORD_TEXT_LIMIT = 4000;
  const worstNames = new Map(
    Array.from({ length: 25 }, (_, i) => [`s${i}`, "\\_".repeat(31) + String.fromCharCode(65 + i)]),
  );
  const ids = [...worstNames.keys()];

  function worstState(): SessionState {
    const state = startSession(
      {
        type: "start",
        now: T0,
        guildId: "123456789012345678",
        channelId: "123456789012345678",
        settings: { soundIds: ids, interval: { minMs: MINUTE, maxMs: 360 * MINUTE } },
        humans: 1,
      },
      deps,
    ).state;
    return {
      ...state,
      plays: Object.fromEntries(ids.map((id) => [id, 9999])),
      // A Mythic drop, so the summary has its "Rarest drop" line too.
      log: [...state.log, { at: T0, type: "play", soundId: ids[0]!, rarity: "mythic" }],
    };
  }

  const size = (view: { title: string; lines: string[] }) =>
    `### ${view.title}\n${view.lines.join("\n")}`.length;

  it.each([
    ["active", (s: SessionState) => s],
    [
      "dormant",
      (s: SessionState) => apply(s, { type: "humansChanged", now: T0 + MINUTE, humans: 0 }),
    ],
    ["ended", (s: SessionState) => apply(s, { type: "deactivate", now: T0 + 999 * 60 * MINUTE })],
  ])("stays within Discord's limit when %s", (_name, toState) => {
    // `<:rarity_legendary:` + an 18-19 digit ID + `>` is under 40 characters.
    const customEmoji = () => "x".repeat(40);
    const mythic = Object.fromEntries(ids.map((id) => [id, "mythic" as const]));
    const view = sessionView(
      toState(worstState()),
      lib(worstNames, mythic),
      customEmoji,
      T0 + 2 * MINUTE,
    );
    const length = size(view);
    expect(length).toBeLessThanOrEqual(DISCORD_TEXT_LIMIT);
  });
});

describe("live card lists", () => {
  it("names the first five and counts the rest", () => {
    const many = new Map(Array.from({ length: 8 }, (_, i) => [`s${i}`, `Sound ${i}`]));
    const state = startSession(
      {
        type: "start",
        now: T0,
        guildId: "g",
        channelId: "vc1",
        settings: { soundIds: [...many.keys()], interval: { minMs: MINUTE, maxMs: 2 * MINUTE } },
        humans: 1,
      },
      deps,
    ).state;
    expect(sessionView(state, lib(many), icon, T0).lines[1]).toBe(
      "Sounds: Sound 0, Sound 1, Sound 2, Sound 3, Sound 4 and 3 more",
    );
  });
});

describe("restarts", () => {
  it("says it's restarting while suspended, without a button", () => {
    const state = apply(start(), { type: "suspend", now: T0 + MINUTE });
    const view = sessionView(state, lib(names), icon, T0 + MINUTE);
    expect(view.title).toBe("💤 Restarting…");
    expect(view.lines.at(-1)).toBe("Back in a moment.");
    expect(view.controls).toBe(false);
  });

  it("notes the restart once back, until the next pause", () => {
    const restored = apply(
      start(),
      { type: "suspend", now: T0 + MINUTE },
      {
        type: "restore",
        now: T0 + 2 * MINUTE,
        lastSeenAt: T0 + MINUTE,
        humans: 1,
        missingSoundIds: [],
      },
    );
    expect(sessionView(restored, lib(names), icon, T0 + 2 * MINUTE).lines.at(-1)).toBe(
      `Resumed after a restart <t:${(T0 + 2 * MINUTE) / 1000}:R>.`,
    );
    const later = apply(
      restored,
      { type: "humansChanged", now: T0 + 3 * MINUTE, humans: 0 },
      { type: "humansChanged", now: T0 + 4 * MINUTE, humans: 1 },
    );
    expect(sessionView(later, lib(names), icon, T0 + 4 * MINUTE).lines.join()).not.toContain(
      "restart",
    );
  });
});

describe("rarity", () => {
  const epic = { boom: "epic" as const };
  const played = (rarity?: Rarity) =>
    apply(start(), {
      type: "playDue",
      now: T0 + MINUTE,
      rarities: new Map(rarity ? [["boom", rarity]] : []),
    });

  it("shows no icons while everything is Common", () => {
    const view = sessionView(played(), lib(names), icon, T0 + MINUTE);
    expect(view.lines.join("\n")).not.toContain("[");
  });

  it("gives every name an icon once one sound is above Common", () => {
    const view = sessionView(start(), lib(names, epic), icon, T0);
    expect(view.lines[1]).toBe("Sounds: [epic] Vine Boom, [common] Bruh");
  });

  it("drops the icons again when the last tier goes back to Common", () => {
    const view = sessionView(start(), lib(names), icon, T0);
    expect(view.lines[1]).toBe("Sounds: Vine Boom, Bruh");
  });

  it("reports the rarest tier as recorded at play time, not the current one", () => {
    const state = apply(start(["boom"]), {
      type: "playDue",
      now: T0 + MINUTE,
      rarities: new Map([["boom", "legendary"]]),
    });
    // Since demoted to Common: the card still remembers the Legendary drop.
    expect(sessionView(state, lib(names), icon, T0 + MINUTE).rarest).toBe("legendary");
  });

  it("reads plays logged before tiers existed as Common", () => {
    const state: SessionState = {
      ...start(),
      log: [{ at: T0, type: "play", soundId: "boom" }],
      plays: { boom: 1 },
    };
    expect(sessionView(state, lib(names), icon, T0).rarest).toBe("common");
  });

  it("names the rarest drop in the summary, but keeps icons out of the title", () => {
    const state = apply(
      start(["boom"]),
      { type: "playDue", now: T0 + MINUTE, rarities: new Map([["boom", "epic"]]) },
      { type: "deactivate", now: T0 + 2 * MINUTE },
    );
    const view = sessionView(state, lib(names, epic), icon, T0 + 2 * MINUTE);
    expect(view.title).toBe("2m of silence occasionally broken by Vine Boom");
    expect(view.lines).toContain("Rarest drop: [epic] Vine Boom");
    expect(view.rarest).toBe("epic");
  });

  it("has no rarest drop line when only Common played", () => {
    const state = apply(played(), { type: "deactivate", now: T0 + 2 * MINUTE });
    const lines = sessionView(state, lib(names), icon, T0 + 2 * MINUTE).lines;
    expect(lines.join("\n")).not.toContain("Rarest drop");
  });
});
