import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_MAX_SOUND_MS } from "../audio/import.js";
import { seededRandom } from "../core/random.js";
import { reduce, startSession } from "../core/session.js";
import type { Db } from "./client.js";
import { getGuildSettings, updateGuildSettings } from "./guild-settings.js";
import { guildSettings, sessions, sounds } from "./schema.js";
import {
  createSession,
  deleteGuildData,
  lastSettings,
  openSessionForGuild,
  openSessions,
  saveSession,
} from "./sessions.js";
import {
  addSound,
  deleteSound,
  getSound,
  listSounds,
  loadAudio,
  MAX_SOUNDS_PER_GUILD,
  updateSound,
} from "./sounds.js";
import { createTestDb } from "./test-db.js";

// PGlite boots in ~2 s, much slower on a loaded machine; don't let vitest's 10 s default fail it.
const SETUP_TIMEOUT_MS = 60_000;

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
}, SETUP_TIMEOUT_MS);
afterAll(() => close());
beforeEach(async () => {
  await db.delete(sounds);
  await db.delete(sessions);
  await db.delete(guildSettings);
});

const audio = (fill: number) => Buffer.from([0x4f, 0x67, 0x67, 0x53, fill, 0x00, 0xff]);

async function add(guildId: string, name: string, fill = 1) {
  const result = await addSound(db, {
    guildId,
    name,
    durationMs: 1200,
    audio: audio(fill),
    uploadedBy: "user1",
  });
  if (!result.ok) throw new Error(`add failed: ${result.reason}`);
  return result.sound;
}

describe("sounds", () => {
  it("starts Common, and changes name and tier together", async () => {
    const sound = await add("g1", "Boom");
    expect(sound.rarity).toBe("common");
    const result = await updateSound(db, "g1", sound.id, { name: "Epic Boom", rarity: "epic" });
    expect(result).toMatchObject({ ok: true, sound: { name: "Epic Boom", rarity: "epic" } });
    expect(await getSound(db, "g1", sound.id)).toMatchObject({ name: "Epic Boom", rarity: "epic" });
  });

  it("keeps names unique on rename, ignoring case, but allows its own name", async () => {
    const a = await add("g1", "Boom");
    await add("g1", "Bruh");
    expect(await updateSound(db, "g1", a.id, { name: "BRUH", rarity: "rare" })).toEqual({
      ok: false,
      reason: "duplicate",
    });
    expect((await updateSound(db, "g1", a.id, { name: "boom", rarity: "rare" })).ok).toBe(true);
  });

  it("never updates another guild's sound (S3)", async () => {
    const other = await add("g2", "Boom");
    expect(await updateSound(db, "g1", other.id, { name: "Mine", rarity: "mythic" })).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(await updateSound(db, "g1", "not-a-uuid", { name: "x", rarity: "rare" })).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(await getSound(db, "g2", other.id)).toMatchObject({ name: "Boom", rarity: "common" });
  });

  it("refuses an unknown tier at the database level", async () => {
    const sound = await add("g1", "Boom");
    await expect(
      updateSound(db, "g1", sound.id, { name: "Boom", rarity: "golden" as never }),
    ).rejects.toThrow();
  });

  it("round-trips audio byte for byte, and lists never include it", async () => {
    const sound = await add("g1", "Vine Boom", 42);
    const list = await listSounds(db, "g1");
    expect(list).toEqual([expect.objectContaining({ id: sound.id, name: "Vine Boom" })]);
    expect(list[0]).not.toHaveProperty("audio");

    const loaded = await loadAudio(db, "g1", [sound.id]);
    expect(Buffer.compare(loaded.get(sound.id)!, audio(42))).toBe(0);
  });

  it("caps a guild at 25 sounds, per guild", async () => {
    for (let i = 0; i < MAX_SOUNDS_PER_GUILD; i++) await add("g1", `s${i}`);
    const result = await addSound(db, {
      guildId: "g1",
      name: "one too many",
      durationMs: 1000,
      audio: audio(0),
      uploadedBy: "u",
    });
    expect(result).toEqual({ ok: false, reason: "limit" });
    // Another guild is unaffected.
    await expect(add("g2", "fine")).resolves.toBeTruthy();
  });

  it("keeps names unique per guild, ignoring case", async () => {
    await add("g1", "Bruh");
    const result = await addSound(db, {
      guildId: "g1",
      name: "BRUH",
      durationMs: 1000,
      audio: audio(0),
      uploadedBy: "u",
    });
    expect(result).toEqual({ ok: false, reason: "duplicate" });
    await expect(add("g2", "bruh")).resolves.toBeTruthy();
  });

  it("lists alphabetically, ignoring case", async () => {
    await add("g1", "zebra");
    await add("g1", "Apple");
    await add("g1", "mango");
    expect((await listSounds(db, "g1")).map((sound) => sound.name)).toEqual([
      "Apple",
      "mango",
      "zebra",
    ]);
  });

  it("never touches another guild's sound by ID (S3)", async () => {
    const theirs = await add("other", "secret");
    expect(await getSound(db, "g1", theirs.id)).toBeNull();
    expect(await deleteSound(db, "g1", theirs.id)).toBe(false);
    expect((await loadAudio(db, "g1", [theirs.id])).size).toBe(0);
    expect(await getSound(db, "other", theirs.id)).not.toBeNull();
  });

  it("treats malformed IDs as not found instead of erroring", async () => {
    expect(await getSound(db, "g1", "not-a-uuid'; drop table sounds;--")).toBeNull();
    expect(await deleteSound(db, "g1", "123")).toBe(false);
    expect((await loadAudio(db, "g1", ["nope"])).size).toBe(0);
  });

  it("deletes a sound", async () => {
    const sound = await add("g1", "gone");
    expect(await deleteSound(db, "g1", sound.id)).toBe(true);
    expect(await listSounds(db, "g1")).toEqual([]);
  });
});

describe("sessions", () => {
  const MINUTE = 60_000;
  const deps = { random: seededRandom(1) };

  function newSession(guildId: string, soundIds: string[], now = 1_000_000) {
    return startSession(
      {
        type: "start",
        now,
        guildId,
        channelId: "vc1",
        settings: { soundIds, interval: { minMs: 2 * MINUTE, maxMs: 45 * MINUTE } },
        humans: 1,
      },
      deps,
    ).state;
  }

  it("round-trips the state", async () => {
    const sound = await add("g1", "boom");
    let state = newSession("g1", [sound.id]);
    const id = (await createSession(db, state, state.startedAt))!;
    ({ state } = reduce(
      state,
      { type: "playDue", now: state.startedAt + 5 * MINUTE, rarities: new Map() },
      deps,
    ));
    state = { ...state, messageId: "msg1" };
    await saveSession(db, id, state, state.startedAt + 5 * MINUTE);

    const [stored] = await openSessions(db);
    expect(stored!.id).toBe(id);
    expect(stored!.state).toEqual(state);
    expect(stored!.lastSeenAt).toBe(state.startedAt + 5 * MINUTE);
  });

  it("allows only one open session per guild", async () => {
    const state = newSession("g1", []);
    expect(await createSession(db, state, state.startedAt)).not.toBeNull();
    expect(await createSession(db, state, state.startedAt)).toBeNull();
    expect(await createSession(db, newSession("g2", []), state.startedAt)).not.toBeNull();
  });

  it("allows a new session once the previous one ended", async () => {
    let state = newSession("g1", []);
    const id = (await createSession(db, state, state.startedAt))!;
    ({ state } = reduce(state, { type: "deactivate", now: state.startedAt + MINUTE }, deps));
    await saveSession(db, id, state, state.startedAt + MINUTE);

    expect(await openSessionForGuild(db, "g1")).toBeNull();
    expect(await createSession(db, newSession("g1", []), state.startedAt)).not.toBeNull();
    expect(await openSessions(db)).toHaveLength(1);
  });

  it("prefills from the latest session, dropping sounds deleted since", async () => {
    const keep = await add("g1", "keep");
    const gone = await add("g1", "gone");
    let old = newSession("g1", [gone.id], 1_000);
    const oldId = (await createSession(db, old, old.startedAt))!;
    ({ state: old } = reduce(old, { type: "deactivate", now: 2_000 }, deps));
    await saveSession(db, oldId, old, 2_000);
    await createSession(db, newSession("g1", [keep.id, gone.id], 5_000), 5_000);
    await deleteSound(db, "g1", gone.id);

    expect(await lastSettings(db, "g1")).toEqual({
      soundIds: [keep.id],
      interval: { minMs: 2 * MINUTE, maxMs: 45 * MINUTE },
    });
    expect(await lastSettings(db, "never-used")).toBeNull();
  });

  it("deletes all of a guild's data, and only that guild's", async () => {
    await add("g1", "a");
    await add("g2", "b");
    await createSession(db, newSession("g1", []), 1);
    await createSession(db, newSession("g2", []), 1);
    await updateGuildSettings(db, "g1", { managerRoleId: "r1" });
    await updateGuildSettings(db, "g2", { managerRoleId: "r2" });

    await deleteGuildData(db, "g1");
    expect(await listSounds(db, "g1")).toEqual([]);
    expect(await openSessionForGuild(db, "g1")).toBeNull();
    expect(await getGuildSettings(db, "g1")).toEqual({
      managerRoleId: null,
      maxSoundMs: DEFAULT_MAX_SOUND_MS,
    });
    expect(await listSounds(db, "g2")).toHaveLength(1);
    expect(await openSessionForGuild(db, "g2")).not.toBeNull();
    expect(await getGuildSettings(db, "g2")).toMatchObject({ managerRoleId: "r2" });
  });
});

describe("guild settings", () => {
  it("defaults to no manager role and the default length", async () => {
    expect(await getGuildSettings(db, "g1")).toEqual({
      managerRoleId: null,
      maxSoundMs: DEFAULT_MAX_SOUND_MS,
    });
  });

  it("changes only the fields it's given", async () => {
    await updateGuildSettings(db, "g1", { managerRoleId: "r1" });
    await updateGuildSettings(db, "g1", { maxSoundMs: 15_000 });
    expect(await getGuildSettings(db, "g1")).toEqual({ managerRoleId: "r1", maxSoundMs: 15_000 });

    await updateGuildSettings(db, "g1", { maxSoundMs: null });
    expect(await getGuildSettings(db, "g1")).toEqual({
      managerRoleId: "r1",
      maxSoundMs: DEFAULT_MAX_SOUND_MS,
    });
  });

  it("sets, replaces and clears the manager role, per guild", async () => {
    await updateGuildSettings(db, "g1", { managerRoleId: "r1" });
    await updateGuildSettings(db, "g2", { managerRoleId: "r9" });
    expect(await getGuildSettings(db, "g1")).toMatchObject({ managerRoleId: "r1" });

    await updateGuildSettings(db, "g1", { managerRoleId: "r2" });
    expect(await getGuildSettings(db, "g1")).toMatchObject({ managerRoleId: "r2" });

    await updateGuildSettings(db, "g1", { managerRoleId: null });
    expect(await getGuildSettings(db, "g1")).toEqual({
      managerRoleId: null,
      maxSoundMs: DEFAULT_MAX_SOUND_MS,
    });
    expect(await getGuildSettings(db, "g2")).toMatchObject({ managerRoleId: "r9" });
  });
});
