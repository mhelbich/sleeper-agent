import { MessageFlags, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import type { Guild, GuildMember } from "discord.js";
import { app } from "../app.js";
import { getGuildSettings } from "../db/guild-settings.js";
import type { GuildSettings } from "../db/guild-settings.js";
import { hasManageServer, isManager } from "../discord/permissions.js";
import { answer } from "../discord/ui.js";
import { settingsPanel } from "../settings/ui.js";
import type { SlashCommand } from "../types.js";

export const settings: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("settings")
    .setDescription("Server settings: manager role, max sound length (Manage Server)")
    .setContexts(0)
    // Only Manage Server may use it, so hiding it from everyone else hides nothing they could use.
    // Discord's setting is only a default an admin can change: the check below still applies.
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  async execute(interaction) {
    if (!interaction.inCachedGuild()) return;
    if (!hasManageServer(interaction.memberPermissions)) {
      return answer(interaction, "Only members with **Manage Server** can change the settings.");
    }
    await interaction.reply({
      ...settingsPanel(await currentSettings(interaction.guild)),
      flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    });
  },
};

/** The guild's settings; a manager role that was deleted since counts as none. */
export async function currentSettings(guild: Guild): Promise<GuildSettings> {
  const settings = await getGuildSettings(app().db, guild.id);
  const { managerRoleId } = settings;
  return {
    ...settings,
    managerRoleId: managerRoleId && guild.roles.cache.has(managerRoleId) ? managerRoleId : null,
  };
}

/** Manage Server, or the server's manager role (docs/design.md, "Permissions"). */
export async function canManage(member: GuildMember): Promise<boolean> {
  // Manage Server needs no database lookup.
  if (hasManageServer(member.permissions)) return true;
  const { managerRoleId } = await currentSettings(member.guild);
  return isManager(member.permissions, member.roles.cache, managerRoleId);
}
