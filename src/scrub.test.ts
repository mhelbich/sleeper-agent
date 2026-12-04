import { describe, expect, it } from "vitest";
import { envSecrets, scrubDeep, scrubString } from "./scrub.js";

// Made-up values in the right shapes; none of these are real credentials.
const FAKE_BOT_TOKEN = "MTIzNDU2Nzg5MDEyMzQ1Njc4.GabcDE.abcdefghijklmnopqrstuvwxyz0123456789AB";

describe("scrubString", () => {
  it("removes bot tokens", () => {
    expect(scrubString(`Authorization: Bot ${FAKE_BOT_TOKEN}`)).toBe(
      "Authorization: Bot [bot-token]",
    );
  });

  it("removes interaction tokens from webhook URLs", () => {
    const url =
      "https://discord.com/api/v10/webhooks/1567825521507573880/aW50ZXJhY3Rpb246MTIzNDU2Nzg5MDpzZWNyZXQ/messages/@original";
    expect(scrubString(url)).toBe(
      "https://discord.com/api/v10/webhooks/1567825521507573880/[interaction-token]/messages/@original",
    );
  });

  it("removes interaction tokens from callback URLs", () => {
    const url =
      "https://discord.com/api/v10/interactions/1567825521507573881/aW50ZXJhY3Rpb246MTIzNDU2Nzg5MDpzZWNyZXQ/callback";
    expect(scrubString(url)).toBe(
      "https://discord.com/api/v10/interactions/1567825521507573881/[interaction-token]/callback",
    );
  });

  it("removes signed attachment links", () => {
    const url =
      "https://cdn.discordapp.com/ephemeral-attachments/1/2/sound.mp3?ex=6720&is=671f&hm=deadbeef&";
    expect(scrubString(`download ${url} failed`)).toBe("download [attachment-url] failed");
  });

  it("removes credentials from connection strings", () => {
    expect(scrubString("postgres://sleeper:hunter2@db:5432/sleeper")).toBe(
      "postgres://[credentials]@db:5432/sleeper",
    );
  });

  it("removes exact secret values, but ignores trivially short ones", () => {
    expect(scrubString("value is s3cr3t-value!", ["s3cr3t-value"])).toBe("value is [secret]!");
    expect(scrubString("abc", ["abc"])).toBe("abc");
  });

  it("leaves ordinary text alone", () => {
    const text = "Session b3af13ad failed to apply an event: Unknown Message";
    expect(scrubString(text)).toBe(text);
  });
});

describe("scrubDeep", () => {
  it("scrubs nested event data without mutating it", () => {
    const event = {
      message: "boom",
      extra: { url: "postgres://u:p@h/d", list: ["ok", `Bot ${FAKE_BOT_TOKEN}`] },
      level: 3,
    };
    const scrubbed = scrubDeep(event);
    expect(scrubbed).toEqual({
      message: "boom",
      extra: { url: "postgres://[credentials]@h/d", list: ["ok", "Bot [bot-token]"] },
      level: 3,
    });
    expect(event.extra.url).toBe("postgres://u:p@h/d");
  });

  it("copies an object referenced twice instead of calling it circular", () => {
    const shared = { url: "postgres://u:p@h/d" };
    expect(scrubDeep({ a: shared, b: shared })).toEqual({
      a: { url: "postgres://[credentials]@h/d" },
      b: { url: "postgres://[credentials]@h/d" },
    });
  });

  it("cuts cycles", () => {
    const node: Record<string, unknown> = { name: "a" };
    node.self = node;
    expect(scrubDeep(node)).toEqual({ name: "a", self: "[circular]" });
  });
});

describe("envSecrets", () => {
  it("collects only the secrets that are set", () => {
    expect(envSecrets({ DISCORD_TOKEN: "t0ken-value", DATABASE_URL: "" })).toEqual(["t0ken-value"]);
  });
});
