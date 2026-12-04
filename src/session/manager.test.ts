import { EventEmitter } from "node:events";
import { Collection, DiscordAPIError, RESTJSONErrorCodes } from "discord.js";
import type { Client, VoiceBasedChannel, VoiceState } from "discord.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { seededRandom } from "../core/random.js";
import { startSession } from "../core/session.js";
import type { SessionSettings } from "../core/session.js";
import type { Db } from "../db/client.js";
import { createSession, openSessions, saveSession } from "../db/sessions.js";
import { sessions, sounds } from "../db/schema.js";
import { addSound, loadAudio } from "../db/sounds.js";
import { createTestDb } from "../db/test-db.js";
import { logEvent } from "../log.js";
import { captureError } from "../sentry.js";
import { SessionManager } from "./manager.js";

// The shell against fakes: @discordjs/voice and the discord.js client are stand-ins, the
// database is PGlite. Covers what the core can't: effect execution, cleanup and restore.

/** Fake voice layer, shared with the vi.mock factory below. */
const voice = vi.hoisted(() => {
  const Status = {
    Signalling: "signalling",
    Connecting: "connecting",
    Ready: "ready",
    Disconnected: "disconnected",
    Destroyed: "destroyed",
  } as const;
  return {
    Status,
    /** The live connection per guild, as @discordjs/voice keeps it. */
    connections: new Map<string, unknown>(),
    players: [] as unknown[],
  };
});

class FakeConnection extends EventEmitter {
  state: { status: string } = { status: voice.Status.Ready };
  /** destroy()'s argument: whether it told Discord it's leaving. */
  destroyedWithAdapter: boolean | null = null;
  readonly subscribe = vi.fn();
  constructor(
    public channelId: string,
    readonly guildId: string,
  ) {
    super();
  }
  readonly rejoin = vi.fn((config?: { channelId?: string }) => {
    if (config?.channelId) this.channelId = config.channelId;
    return true;
  });
  destroy(adapterAvailable = true): void {
    this.state = { status: voice.Status.Destroyed };
    this.destroyedWithAdapter = adapterAvailable;
    voice.connections.delete(this.guildId);
  }
}

class FakePlayer extends EventEmitter {
  readonly play = vi.fn();
  readonly stop = vi.fn();
}

vi.mock("@discordjs/voice", () => ({
  VoiceConnectionStatus: voice.Status,
  StreamType: { OggOpus: "ogg/opus" },
  NoSubscriberBehavior: { Pause: "pause" },
  createAudioPlayer: () => {
    const player = new FakePlayer();
    voice.players.push(player);
    return player;
  },
  createAudioResource: (input: unknown) => ({ input }),
  // Like the real one: an existing connection for the guild is reused (and rejoined).
  joinVoiceChannel: ({ channelId, guildId }: { channelId: string; guildId: string }) => {
    const existing = voice.connections.get(guildId) as FakeConnection | undefined;
    if (existing) {
      existing.rejoin({ channelId });
      return existing;
    }
    const connection = new FakeConnection(channelId, guildId);
    voice.connections.set(guildId, connection);
    return connection;
  },
  // No waiting: a connection is in the state already, or it "times out" right away.
  entersState: (target: FakeConnection, status: string) =>
    target.state.status === status ? Promise.resolve(target) : Promise.reject(new Error("timeout")),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn(), flushErrors: vi.fn() }));
vi.mock("../log.js", () => ({ logEvent: vi.fn() }));
vi.mock("../timeline/png.js", () => ({
  timelinePng: vi.fn(() => Promise.resolve(Buffer.from("png"))),
}));
vi.mock("../db/sounds.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../db/sounds.js")>();
  return { ...original, loadAudio: vi.fn(original.loadAudio) };
});
vi.mock("../db/sessions.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../db/sessions.js")>();
  return { ...original, saveSession: vi.fn(original.saveSession) };
});

const BOT = "bot-user";
const GUILD = "guild-1";
const MINUTE = 60_000;

/** A voice channel that is also its own text chat (where the session card lives). */
function fakeChannel(id: string, humans: number) {
  let posted = 0;
  const channel = {
    id,
    /** The bot's Attach Files permission here. */
    canAttach: true,
    isVoiceBased: () => true,
    isSendable: () => true,
    isDMBased: () => false,
    permissionsFor: () => ({ has: () => channel.canAttach }),
    members: new Collection(
      Array.from({ length: humans }, (_, i) => [`user-${i}`, { user: { bot: false } }] as const),
    ),
    send: vi.fn(() => Promise.resolve({ id: `message-${++posted}` })),
    messages: { edit: vi.fn(() => Promise.resolve({})) },
    guild: undefined as unknown,
  };
  return channel;
}
type FakeChannel = ReturnType<typeof fakeChannel>;

function fakeWorld() {
  const guild = {
    id: GUILD,
    available: true,
    voiceAdapterCreator: () => ({}),
    channels: { cache: new Map<string, FakeChannel>() },
  };
  const client = {
    user: { id: BOT },
    guilds: { cache: new Map([[GUILD, guild]]) },
    channels: { cache: new Map<string, FakeChannel>() },
  };
  const addChannel = (id: string, humans: number) => {
    const channel = fakeChannel(id, humans);
    channel.guild = guild;
    guild.channels.cache.set(id, channel);
    client.channels.cache.set(id, channel);
    return channel;
  };
  return { guild, client: client as unknown as Client<true>, addChannel };
}

function botVoice(before: string | null, after: string | null, world: World) {
  const state = (channelId: string | null) =>
    ({
      id: BOT,
      channelId,
      guild: world.guild,
      channel: channelId ? world.guild.channels.cache.get(channelId) : null,
    }) as unknown as VoiceState;
  return [state(before), state(after)] as const;
}

type World = ReturnType<typeof fakeWorld>;

let db: Db;
let close: () => Promise<void>;
let world: World;
let manager: SessionManager;
let vc1: FakeChannel;
let settings: SessionSettings;

// One database for the file: migrating a fresh PGlite per test costs over a second each.
beforeAll(async () => {
  ({ db, close } = await createTestDb());
}, 60_000);
afterAll(() => close());

beforeEach(async () => {
  await db.delete(sounds);
  await db.delete(sessions);
  vi.clearAllMocks();
  voice.connections.clear();
  voice.players.length = 0;
  world = fakeWorld();
  vc1 = world.addChannel("vc1", 2);
  const added = await addSound(db, {
    guildId: GUILD,
    name: "Vine Boom",
    durationMs: 1_000,
    audio: Buffer.from("OggS"),
    uploadedBy: "user-0",
  });
  if (!added.ok) throw new Error("fixture sound");
  settings = { soundIds: [added.sound.id], interval: { minMs: MINUTE, maxMs: 2 * MINUTE } };
  manager = new SessionManager(world.client, db, seededRandom(1));
});

// Clears any session's timers.
afterEach(() => manager.forget(GUILD));

const lastPlayer = () => voice.players.at(-1) as FakePlayer;
const connection = () => voice.connections.get(GUILD) as FakeConnection | undefined;

async function started() {
  const result = await manager.start(vc1 as unknown as VoiceBasedChannel, settings);
  expect(result).toEqual({ ok: true });
  return manager.get(GUILD)!;
}

/** A session row left open by a crash: what restoreAll finds on boot. */
async function crashedSession() {
  const { state } = startSession(
    {
      type: "start",
      now: Date.now() - MINUTE,
      guildId: GUILD,
      channelId: "vc1",
      settings,
      humans: 2,
    },
    { random: seededRandom(1) },
  );
  const id = await createSession(db, state, Date.now() - MINUTE);
  expect(id).not.toBeNull();
  return id!;
}

describe("playback", () => {
  it("survives a broken stream (the player's error event)", async () => {
    await started();
    expect(() => lastPlayer().emit("error", new Error("demux failed"))).not.toThrow();
    expect(captureError).toHaveBeenCalledWith(
      expect.stringContaining("playback failed"),
      expect.any(Error),
    );
  });

  it("plays through a ready connection and counts it", async () => {
    await started();
    await manager.playNow(GUILD);
    expect(lastPlayer().play).toHaveBeenCalledOnce();
    expect(Object.values(manager.get(GUILD)!.state.plays)).toEqual([1]);
  });

  it("takes back a play when the connection isn't ready", async () => {
    await started();
    connection()!.state = { status: voice.Status.Connecting };
    await manager.playNow(GUILD);
    await vi.waitFor(() => expect(manager.get(GUILD)!.state.plays).toEqual({}));
    expect(lastPlayer().play).not.toHaveBeenCalled();
    expect(manager.get(GUILD)!.state.log.some((entry) => entry.type === "play")).toBe(false);
    expect(logEvent).toHaveBeenCalledWith("session.playFailed", expect.any(Object));
  });
});

describe("ending and cleanup", () => {
  it("destroys the connection after a kick, so the next session gets a fresh one", async () => {
    await started();
    const first = connection()!;
    manager.onVoiceState(...botVoice("vc1", null, world));
    await vi.waitFor(() => expect(manager.get(GUILD)).toBeUndefined());
    expect(first.state.status).toBe(voice.Status.Destroyed);

    await started();
    expect(connection()).not.toBe(first);
    expect(connection()!.listenerCount(voice.Status.Disconnected)).toBe(1);
  });

  it("forget() drops the session without telling Discord, and skips work already queued", async () => {
    await started();
    const live = connection()!;
    const queued = manager.playNow(GUILD);
    manager.forget(GUILD);
    await queued;
    expect(manager.get(GUILD)).toBeUndefined();
    expect(live.destroyedWithAdapter).toBe(false);
    expect(lastPlayer().play).not.toHaveBeenCalled();
  });

  it("retries the final write, so no row stays open", async () => {
    await started();
    vi.mocked(saveSession).mockRejectedValueOnce(new Error("connection reset"));
    await manager.dispatch(GUILD, { type: "deactivate", now: Date.now() });
    expect(manager.get(GUILD)).toBeUndefined();
    expect(await openSessions(db)).toEqual([]);
  });
});

describe("moves", () => {
  it("ignores its own join echoing back", async () => {
    const before = (await started()).state.log.length;
    manager.onVoiceState(...botVoice(null, "vc1", world));
    await manager.dispatch(GUILD, { type: "libraryChanged", now: Date.now() });
    expect(manager.get(GUILD)!.state.log).toHaveLength(before);
  });

  it("ends up in the right channel after a quick move away and back", async () => {
    world.addChannel("vc2", 1);
    await started();
    manager.onVoiceState(...botVoice("vc1", "vc2", world));
    manager.onVoiceState(...botVoice("vc2", "vc1", world));
    await manager.dispatch(GUILD, { type: "libraryChanged", now: Date.now() });
    expect(manager.get(GUILD)!.state.channelId).toBe("vc1");
  });
});

describe("the session card", () => {
  it("stops editing once the bot lost access, without an error report per play", async () => {
    await started();
    vc1.messages.edit.mockRejectedValue(
      new DiscordAPIError(
        { code: RESTJSONErrorCodes.MissingAccess, message: "Missing Access" },
        RESTJSONErrorCodes.MissingAccess,
        403,
        "PATCH",
        "/channels/vc1/messages/message-1",
        {},
      ),
    );
    await manager.playNow(GUILD);
    await manager.playNow(GUILD);
    expect(vc1.messages.edit).toHaveBeenCalledOnce();
    expect(captureError).not.toHaveBeenCalled();
    expect(logEvent).toHaveBeenCalledWith("session.messageBlocked", expect.any(Object));
    // The session itself carries on.
    expect(lastPlayer().play).toHaveBeenCalledTimes(2);
  });
});

describe("the summary", () => {
  async function endedWithPlays() {
    await started();
    await manager.playNow(GUILD);
    await manager.dispatch(GUILD, { type: "deactivate", now: Date.now() });
    const calls = vc1.messages.edit.mock.calls as unknown as [string, { files: unknown[] }][];
    return calls.at(-1)![1];
  }

  it("carries the timeline image", async () => {
    expect((await endedWithPlays()).files).toHaveLength(1);
  });

  it("goes out without the image when Discord refuses it despite the permission check", async () => {
    await started();
    await manager.playNow(GUILD);
    // The fake's edit takes no arguments; the real one gets (id, body).
    (vc1.messages.edit as Mock).mockImplementation((_id: string, body: { files: unknown[] }) =>
      body.files.length > 0 ? Promise.reject(missingPermissions()) : Promise.resolve({}),
    );
    await manager.dispatch(GUILD, { type: "deactivate", now: Date.now() });
    const calls = vc1.messages.edit.mock.calls as unknown as [string, { files: unknown[] }][];
    expect(calls.at(-1)![1].files).toEqual([]);
    expect(logEvent).toHaveBeenCalledWith("session.imageRefused", expect.any(Object));
    expect(logEvent).not.toHaveBeenCalledWith("session.messageBlocked", expect.any(Object));
  });

  it("goes out without the image when the bot can't attach files", async () => {
    vc1.canAttach = false;
    expect((await endedWithPlays()).files).toEqual([]);
    expect(captureError).not.toHaveBeenCalled();
  });
});

function missingPermissions() {
  return new DiscordAPIError(
    { code: RESTJSONErrorCodes.MissingPermissions, message: "Missing Permissions" },
    RESTJSONErrorCodes.MissingPermissions,
    403,
    "PATCH",
    "/channels/vc1/messages/message-1",
    {},
  );
}

describe("restore on boot", () => {
  it("retries loading the sounds after a database blip", async () => {
    await crashedSession();
    vi.mocked(loadAudio).mockRejectedValueOnce(new Error("connection reset"));
    await manager.restoreAll();
    expect(manager.get(GUILD)?.state.status).toBe("active");
    expect(connection()).toBeDefined();
  });

  it("waits for a guild that's unavailable at boot instead of closing its session", async () => {
    const id = await crashedSession();
    world.guild.available = false;
    await manager.restoreAll();
    expect(manager.get(GUILD)).toBeUndefined();
    expect((await openSessions(db)).map((session) => session.id)).toEqual([id]);

    world.guild.available = true;
    manager.onGuildAvailable(GUILD);
    await vi.waitFor(() => expect(manager.get(GUILD)?.state.status).toBe("active"));
  });

  it("closes the session when the channel is really gone", async () => {
    await crashedSession();
    world.guild.channels.cache.delete("vc1");
    await manager.restoreAll();
    expect(manager.get(GUILD)).toBeUndefined();
    expect(await openSessions(db)).toEqual([]);
  });
});
