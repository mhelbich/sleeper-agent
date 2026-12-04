import type { MessageComponentInteraction } from "discord.js";
import { app } from "../app.js";
import { currentSettings } from "../commands/settings.js";
import { updateGuildSettings } from "../db/guild-settings.js";
import type { GuildSettingsPatch } from "../db/guild-settings.js";
import { hasManageServer } from "../discord/permissions.js";
import { answer } from "../discord/ui.js";
import { logEvent } from "../log.js";
import { SETTINGS_PREFIX, settingsPanel, SOUND_LENGTH_CHOICES_MS } from "../settings/ui.js";
import type { ComponentHandler } from "../types.js";

// set:role (role select) · set:clear (button) · set:length (select)
// Picked values are form values: untrusted (S3). The role must be one of this guild's, not
// @everyone; the length must be one of the offered choices.

export const settingsHandler: ComponentHandler = {
  prefix: SETTINGS_PREFIX,
  async execute(interaction, [action]) {
    if (!interaction.inCachedGuild() || interaction.isModalSubmit()) return;
    // Checked again here: the panel may outlive a permission change.
    if (!hasManageServer(interaction.memberPermissions)) {
      return answer(interaction, "Only members with **Manage Server** can change the settings.");
    }
    const guildId = interaction.guildId;

    if (action === "role" && interaction.isRoleSelectMenu()) {
      const role = interaction.guild.roles.cache.get(interaction.values[0] ?? "");
      // @everyone's ID is the guild's: as manager role it would make every member a manager.
      if (!role || role.id === guildId) {
        return answer(interaction, "Pick a role other than @everyone.");
      }
      return save(interaction, { managerRoleId: role.id }, "Saved.");
    }

    if (action === "clear" && interaction.isButton()) {
      return save(interaction, { managerRoleId: null }, "Manager role removed.");
    }

    if (action === "length" && interaction.isStringSelectMenu()) {
      const ms = Number(interaction.values[0]);
      if (!SOUND_LENGTH_CHOICES_MS.includes(ms)) return answer(interaction, "Pick a length.");
      return save(interaction, { maxSoundMs: ms }, "Saved.");
    }
  },
};

async function save(
  interaction: MessageComponentInteraction<"cached">,
  patch: GuildSettingsPatch,
  note: string,
): Promise<void> {
  const guildId = interaction.guildId;
  await updateGuildSettings(app().db, guildId, patch);
  logEvent("settings.update", { guildId, ...patch, by: interaction.user.id });
  await interaction.update(settingsPanel(await currentSettings(interaction.guild), note));
}
