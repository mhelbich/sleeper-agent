import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { SlashCommandSubcommandBuilder } from "discord.js";
import { app } from "../app.js";
import { MAX_UPLOAD_BYTES } from "../audio/import.js";
import { MAX_VIDEO_S } from "../audio/url-import.js";
import { MAX_NAME_LENGTH } from "../core/input.js";
import { RARITIES, RARITY_NAMES } from "../core/rarity.js";
import { listSounds } from "../db/sounds.js";
import { addFromCommand } from "../sounds/add.js";
import { rarityShare } from "../discord/rarity.js";
import { overview } from "../sounds/ui.js";
import type { SlashCommand } from "../types.js";

/** Options both `add` subcommands share, after their required source option. */
function withSoundOptions(sub: SlashCommandSubcommandBuilder): SlashCommandSubcommandBuilder {
  return sub
    .addStringOption((option) =>
      option
        .setName("name")
        .setDescription("What the sound is called in the library")
        .setRequired(true)
        .setMinLength(1)
        .setMaxLength(MAX_NAME_LENGTH),
    )
    .addStringOption((option) =>
      option
        .setName("rarity")
        .setDescription("How often it plays compared to the others (default: Common)")
        .addChoices(
          RARITIES.map((tier) => ({
            name: `${RARITY_NAMES[tier]} (${rarityShare(tier)})`,
            value: tier,
          })),
        ),
    )
    .addStringOption((option) =>
      option
        .setName("start")
        .setDescription("Start this far in, e.g. 1.5 or 1:03 (seconds or m:ss)")
        .setMaxLength(10),
    )
    .addStringOption((option) =>
      option
        .setName("end")
        .setDescription("Stop here, e.g. 4 or 1:07 (seconds or m:ss)")
        .setMaxLength(10),
    );
}

export const sounds: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("sounds")
    .setDescription("The server's sound library")
    .setContexts(0) // guilds only
    .addSubcommandGroup((group) =>
      group
        .setName("add")
        .setDescription("Add a sound (managers)")
        .addSubcommand((sub) =>
          withSoundOptions(
            sub
              .setName("file")
              .setDescription("Add a sound from an audio file")
              .addAttachmentOption((option) =>
                option
                  .setName("file")
                  .setDescription(
                    `Ogg, MP3, M4A, WAV or FLAC, up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB`,
                  )
                  .setRequired(true),
              ),
          ),
        )
        .addSubcommand((sub) =>
          withSoundOptions(
            sub
              .setName("link")
              .setDescription("Add a sound from a YouTube or myinstants.com link")
              .addStringOption((option) =>
                option
                  .setName("url")
                  .setDescription(
                    `A YouTube video (up to ${MAX_VIDEO_S / 60} min) or a myinstants.com sound`,
                  )
                  .setRequired(true)
                  .setMaxLength(200),
              ),
          ),
        ),
    )
    .addSubcommand((sub) => sub.setName("list").setDescription("Browse and preview the sounds")),

  async execute(interaction) {
    if (!interaction.inCachedGuild()) return;

    if (interaction.options.getSubcommandGroup() === "add") {
      const kind = interaction.options.getSubcommand();
      if (kind === "file" || kind === "link") await addFromCommand(interaction, kind);
      return;
    }

    const list = await listSounds(app().db, interaction.guildId);
    await interaction.reply({
      ...overview(list),
      flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
    });
  },
};
