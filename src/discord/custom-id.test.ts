import { describe, expect, it } from "vitest";
import { decodeCustomId, encodeCustomId } from "./custom-id.js";

describe("customId", () => {
  it("round-trips a prefix and args", () => {
    const id = encodeCustomId("snd", "play", "0b5c3d6e-3f2a-4a7e-9c1d-2b3c4d5e6f70");
    expect(decodeCustomId(id)).toEqual({
      prefix: "snd",
      args: ["play", "0b5c3d6e-3f2a-4a7e-9c1d-2b3c4d5e6f70"],
    });
  });

  it("rejects the separator inside a part", () => {
    expect(() => encodeCustomId("a", "b:c")).toThrow();
  });

  it("rejects ids over Discord's 100-character limit", () => {
    expect(() => encodeCustomId("p", "x".repeat(100))).toThrow();
    expect(encodeCustomId("p", "x".repeat(98))).toHaveLength(100);
  });

  it("decodes garbage without throwing", () => {
    expect(decodeCustomId("")).toEqual({ prefix: "", args: [] });
  });
});
