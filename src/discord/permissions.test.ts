import { PermissionFlagsBits, PermissionsBitField } from "discord.js";
import { describe, expect, it } from "vitest";
import { hasManageServer, isManager, missingVoicePermissions } from "./permissions.js";

const bits = (...flags: bigint[]) => new PermissionsBitField(flags);
const roles = (...ids: string[]) => new Set(ids);

describe("hasManageServer", () => {
  it("allows Manage Server and Administrator", () => {
    expect(hasManageServer(bits(PermissionFlagsBits.ManageGuild))).toBe(true);
    expect(hasManageServer(bits(PermissionFlagsBits.Administrator))).toBe(true);
  });

  it("refuses everyone else", () => {
    expect(
      hasManageServer(bits(PermissionFlagsBits.SendMessages, PermissionFlagsBits.Connect)),
    ).toBe(false);
    expect(hasManageServer(bits())).toBe(false);
    expect(hasManageServer(null)).toBe(false);
  });
});

describe("isManager", () => {
  it("allows Manage Server, with or without a manager role", () => {
    expect(isManager(bits(PermissionFlagsBits.ManageGuild), roles(), null)).toBe(true);
    expect(isManager(bits(PermissionFlagsBits.Administrator), roles(), "r1")).toBe(true);
  });

  it("allows members with the manager role", () => {
    expect(isManager(bits(), roles("r0", "r1"), "r1")).toBe(true);
    expect(isManager(null, roles("r1"), "r1")).toBe(true);
  });

  it("refuses other roles, and everyone when no manager role is set", () => {
    expect(isManager(bits(PermissionFlagsBits.SendMessages), roles("r0"), "r1")).toBe(false);
    expect(isManager(bits(), roles("r1"), null)).toBe(false);
    expect(isManager(null, roles(), null)).toBe(false);
  });
});

describe("missingVoicePermissions", () => {
  it("names what's missing", () => {
    expect(missingVoicePermissions(bits(PermissionFlagsBits.ViewChannel))).toEqual([
      "Connect",
      "Speak",
      "Send Messages",
    ]);
  });

  it("is empty when everything is there", () => {
    const all = bits(
      PermissionFlagsBits.ViewChannel,
      PermissionFlagsBits.Connect,
      PermissionFlagsBits.Speak,
      PermissionFlagsBits.SendMessages,
    );
    expect(missingVoicePermissions(all)).toEqual([]);
  });
});
