import { ChannelType, PermissionFlagsBits, PermissionsBitField } from "discord.js";
import type { GuildMember, VoiceBasedChannel } from "discord.js";

/** Manage Server (Administrator implies it). Alone it decides who may change the manager role. */
export function hasManageServer(permissions: Readonly<PermissionsBitField> | null): boolean {
  return permissions?.has(PermissionFlagsBits.ManageGuild) ?? false;
}

/**
 * Managers: Manage Server, or the server's manager role if one is set (docs/design.md,
 * "Permissions"). `roles` is the member's role IDs (a role cache or a Set).
 */
export function isManager(
  permissions: Readonly<PermissionsBitField> | null,
  roles: { has(roleId: string): boolean },
  managerRoleId: string | null,
): boolean {
  return hasManageServer(permissions) || (managerRoleId !== null && roles.has(managerRoleId));
}

/** What the bot needs in a session's voice channel, with names for the error message. */
const REQUIRED_IN_VOICE = [
  [PermissionFlagsBits.ViewChannel, "View Channel"],
  [PermissionFlagsBits.Connect, "Connect"],
  [PermissionFlagsBits.Speak, "Speak"],
  // The session message lives in the voice channel's text chat.
  [PermissionFlagsBits.SendMessages, "Send Messages"],
] as const;

/** Permission names the bot is missing in a channel; empty when it has them all. */
export function missingVoicePermissions(
  permissions: Readonly<PermissionsBitField> | null,
): string[] {
  return REQUIRED_IN_VOICE.filter(([flag]) => !permissions?.has(flag)).map(([, name]) => name);
}

/** Why a session can't run in this channel, or null if it can. Stage and AFK: refused in v1. */
export function channelProblem(channel: VoiceBasedChannel, me: GuildMember): string | null {
  if (channel.type === ChannelType.GuildStageVoice) {
    return "Stage channels aren't supported. Use a regular voice channel.";
  }
  if (channel.id === channel.guild.afkChannelId) {
    return "Not in the AFK channel. Nobody would hear it anyway.";
  }
  const missing = missingVoicePermissions(channel.permissionsFor(me));
  if (missing.length > 0) {
    return `I'm missing these permissions in ${channel.toString()}: ${missing.join(", ")}.`;
  }
  return null;
}

/** Humans in a voice channel; bots (including this one) don't count as listeners. */
export function humansIn(channel: VoiceBasedChannel | null | undefined): number {
  return channel?.members.filter((member) => !member.user.bot).size ?? 0;
}
