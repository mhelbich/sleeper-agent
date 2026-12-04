import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  escapeMarkdown,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { InteractionReplyOptions, InteractionUpdateOptions } from "discord.js";
import { MAX_NAME_LENGTH } from "../core/input.js";
import { RARITIES, RARITY_NAMES } from "../core/rarity.js";
import type { SoundMeta } from "../db/sounds.js";
import { MAX_SOUNDS_PER_GUILD } from "../db/sounds.js";
import { encodeCustomId } from "../discord/custom-id.js";
import {
  listIcons,
  rarityEmoji,
  rarityIcon,
  rarityLabel,
  rarityShare,
  SHARES_LINE,
} from "../discord/rarity.js";
import { ACCENT } from "../discord/ui.js";

export const SOUNDS_PREFIX = "snd";

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** The library overview: every sound, plus a select to open one. */
export function overview(
  sounds: SoundMeta[],
  note?: string,
): InteractionReplyOptions & InteractionUpdateOptions {
  const icons = listIcons(sounds.map((sound) => sound.rarity));
  const lines = sounds.map(
    (sound) =>
      `${icons ? `${rarityIcon(sound.rarity)} ` : ""}**${escapeMarkdown(sound.name)}** · ${seconds(sound.durationMs)} · by <@${sound.uploadedBy}>`,
  );
  const body =
    sounds.length === 0
      ? "No sounds yet. Add one with `/sounds add`."
      : `${lines.join("\n")}\n-# ${sounds.length}/${MAX_SOUNDS_PER_GUILD} sounds\n-# ${SHARES_LINE}`;
  const container = new ContainerBuilder()
    .setAccentColor(ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### Sound library\n${note ? `${note}\n\n` : ""}${body}`),
    );
  if (sounds.length > 0) {
    container.addActionRowComponents(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(encodeCustomId(SOUNDS_PREFIX, "pick"))
          .setPlaceholder("Pick a sound…")
          .addOptions(
            sounds.map((sound) => {
              const option = new StringSelectMenuOptionBuilder()
                .setLabel(sound.name)
                .setValue(sound.id)
                .setDescription(`${RARITY_NAMES[sound.rarity]} · ${seconds(sound.durationMs)}`);
              return icons ? option.setEmoji(rarityEmoji(sound.rarity)) : option;
            }),
          ),
      ),
    );
  }
  return { components: [container], flags: MessageFlags.IsComponentsV2 };
}

/** One sound: preview, edit, delete, back. `note`: a line above it ("Saved."). */
export function detail(sound: SoundMeta, note?: string): InteractionUpdateOptions {
  const container = new ContainerBuilder()
    .setAccentColor(ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${note ? `${note}\n` : ""}### ${escapeMarkdown(sound.name)}\n${rarityLabel(sound.rarity)} · ${seconds(sound.durationMs)} · added by <@${sound.uploadedBy}> <t:${Math.floor(sound.createdAt.getTime() / 1000)}:R>`,
      ),
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(encodeCustomId(SOUNDS_PREFIX, "play", sound.id))
          .setStyle(ButtonStyle.Primary)
          .setLabel("▶ Preview"),
        new ButtonBuilder()
          .setCustomId(encodeCustomId(SOUNDS_PREFIX, "edit", sound.id))
          .setStyle(ButtonStyle.Secondary)
          .setLabel("Edit"),
        new ButtonBuilder()
          .setCustomId(encodeCustomId(SOUNDS_PREFIX, "del", sound.id))
          .setStyle(ButtonStyle.Danger)
          .setLabel("Delete"),
        new ButtonBuilder()
          .setCustomId(encodeCustomId(SOUNDS_PREFIX, "back"))
          .setStyle(ButtonStyle.Secondary)
          .setLabel("← Back"),
      ),
    );
  return { components: [container] };
}

/** Name and rarity of one sound (managers). */
export function editSoundModal(sound: SoundMeta): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(encodeCustomId(SOUNDS_PREFIX, "editform", sound.id))
    .setTitle("Edit the sound")
    .addLabelComponents(
      new LabelBuilder()
        .setLabel("Name")
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId("name")
            .setStyle(TextInputStyle.Short)
            .setMinLength(1)
            .setMaxLength(MAX_NAME_LENGTH)
            .setRequired(true)
            .setValue(sound.name),
        ),
      new LabelBuilder()
        .setLabel("Rarity")
        .setDescription("How often it plays compared to the others")
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId("rarity")
            .setMinValues(1)
            .setMaxValues(1)
            .addOptions(
              RARITIES.map((tier) =>
                new StringSelectMenuOptionBuilder()
                  .setLabel(RARITY_NAMES[tier])
                  .setDescription(
                    tier === "common"
                      ? "Whatever the rarer tiers leave"
                      : `${rarityShare(tier)} of plays`,
                  )
                  .setValue(tier)
                  .setEmoji(rarityEmoji(tier))
                  .setDefault(tier === sound.rarity),
              ),
            ),
        ),
    );
}

export function confirmDelete(sound: SoundMeta): InteractionUpdateOptions {
  const container = new ContainerBuilder()
    .setAccentColor(ACCENT)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`Delete **${escapeMarkdown(sound.name)}** for good?`),
    )
    .addActionRowComponents(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(encodeCustomId(SOUNDS_PREFIX, "delok", sound.id))
          .setStyle(ButtonStyle.Danger)
          .setLabel("Delete"),
        new ButtonBuilder()
          .setCustomId(encodeCustomId(SOUNDS_PREFIX, "back"))
          .setStyle(ButtonStyle.Secondary)
          .setLabel("Cancel"),
      ),
    );
  return { components: [container] };
}
