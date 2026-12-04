import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  RoleSelectMenuBuilder,
  SeparatorBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
} from "discord.js";
import type { InteractionReplyOptions, InteractionUpdateOptions } from "discord.js";
import { DEFAULT_MAX_SOUND_MS, HARD_MAX_SOUND_MS } from "../audio/import.js";
import type { GuildSettings } from "../db/guild-settings.js";
import { encodeCustomId } from "../discord/custom-id.js";
import { ACCENT } from "../discord/ui.js";

export const SETTINGS_PREFIX = "set";

/** The lengths /settings offers: whole seconds up to the hard limit. */
export const SOUND_LENGTH_CHOICES_MS = Array.from(
  { length: HARD_MAX_SOUND_MS / 1000 },
  (_, i) => (i + 1) * 1000,
);

/**
 * The /settings panel. `managerRoleId` must be a role that still exists (null otherwise). Role
 * mentions render as names and never ping (S2).
 */
export function settingsPanel(
  settings: GuildSettings,
  note?: string,
): InteractionReplyOptions & InteractionUpdateOptions {
  const { managerRoleId, maxSoundMs } = settings;
  const current = managerRoleId ? `<@&${managerRoleId}>` : "none";
  const container = new ContainerBuilder()
    .setAccentColor(ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### Settings\n${note ? `${note}\n\n` : ""}**Manager role:** ${current}\n` +
          "-# Members with this role can add and delete sounds and deactivate any session, " +
          "like members with Manage Server. Only Manage Server can change it.",
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<RoleSelectMenuBuilder>().addComponents(
        new RoleSelectMenuBuilder()
          .setCustomId(encodeCustomId(SETTINGS_PREFIX, "role"))
          .setPlaceholder("Pick a manager role…")
          .setMinValues(1)
          .setMaxValues(1)
          .setDefaultRoles(managerRoleId ? [managerRoleId] : []),
      ),
    );
  if (managerRoleId) {
    container.addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(encodeCustomId(SETTINGS_PREFIX, "clear"))
          .setStyle(ButtonStyle.Secondary)
          .setLabel("Remove manager role"),
      ),
    );
  }
  container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**Max sound length:** ${maxSoundMs / 1000} s\n` +
          "-# New sounds are cut to this. Sounds already in the library stay as they are.",
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(encodeCustomId(SETTINGS_PREFIX, "length"))
          .addOptions(
            SOUND_LENGTH_CHOICES_MS.map((ms) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(`${ms / 1000} s${ms === DEFAULT_MAX_SOUND_MS ? " (default)" : ""}`)
                .setValue(String(ms))
                .setDefault(ms === maxSoundMs),
            ),
          ),
      ),
    );
  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}
