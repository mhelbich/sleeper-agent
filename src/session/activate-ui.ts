import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  escapeMarkdown,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { SessionSettings } from "../core/session.js";
import type { SoundMeta } from "../db/sounds.js";
import { encodeCustomId } from "../discord/custom-id.js";
import { listIcons, rarityEmoji } from "../discord/rarity.js";
import { SESSION_PREFIX } from "./render.js";

export const ACTIVATE_PREFIX = "act";

/** First-session defaults (minutes). */
const DEFAULT_MIN_MINUTES = 2;
const DEFAULT_MAX_MINUTES = 45;

const minutes = (ms: number) => String(Math.round((ms / 60_000) * 100) / 100);

/** The /activate form, prefilled from the server's last session. */
export function activateModal(
  channelId: string,
  library: SoundMeta[],
  last: SessionSettings | null,
): ModalBuilder {
  return settingsModal(
    encodeCustomId(ACTIVATE_PREFIX, "form", channelId),
    "Activate the agent",
    library,
    last,
  );
}

/**
 * The same form for a running session, prefilled with its current settings. `version` is the
 * settings version it was opened on (core `settingsVersion`), so a save after someone else's
 * change is refused instead of overwriting it.
 */
export function editModal(
  sessionId: string,
  version: number,
  library: SoundMeta[],
  current: SessionSettings,
): ModalBuilder {
  return settingsModal(
    encodeCustomId(SESSION_PREFIX, "form", sessionId, version),
    "Edit the session",
    library,
    current,
  );
}

/** A save that came too late: what the session is set to now, and a fresh form. */
export function staleEdit(
  sessionId: string,
  current: SessionSettings,
  names: ReadonlyMap<string, string>,
) {
  const sounds = current.soundIds
    .map((id) => escapeMarkdown(names.get(id) ?? "a deleted sound"))
    .join(", ");
  const { minMs, maxMs } = current.interval;
  return {
    content: [
      "Someone changed the session while you were editing, so yours wasn't saved. It's now:",
      `Sounds: ${sounds}`,
      `Gaps: ${minutes(minMs)}–${minutes(maxMs)} min`,
    ].join("\n"),
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(encodeCustomId(SESSION_PREFIX, "edit", sessionId))
          .setStyle(ButtonStyle.Primary)
          .setLabel("Edit again"),
      ),
    ],
  };
}

function settingsModal(
  customId: string,
  title: string,
  library: SoundMeta[],
  /** Settings to prefill; null → first-session defaults. */
  last: SessionSettings | null,
): ModalBuilder {
  const preselected = new Set(last?.soundIds ?? []);
  const icons = listIcons(library.map((sound) => sound.rarity));
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(title)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel("Sounds")
        .setDescription("One for the classic, several for a mix")
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId("sounds")
            .setMinValues(1)
            .setMaxValues(library.length)
            .addOptions(
              library.map((sound) => {
                const option = new StringSelectMenuOptionBuilder()
                  .setLabel(sound.name)
                  .setValue(sound.id)
                  .setDefault(preselected.has(sound.id));
                return icons ? option.setEmoji(rarityEmoji(sound.rarity)) : option;
              }),
            ),
        ),
      new LabelBuilder().setLabel("Shortest gap (minutes)").setTextInputComponent(
        new TextInputBuilder()
          .setCustomId("min")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(6)
          .setValue(last ? minutes(last.interval.minMs) : String(DEFAULT_MIN_MINUTES)),
      ),
      new LabelBuilder().setLabel("Longest gap (minutes)").setTextInputComponent(
        new TextInputBuilder()
          .setCustomId("max")
          .setStyle(TextInputStyle.Short)
          .setMaxLength(6)
          .setValue(last ? minutes(last.interval.maxMs) : String(DEFAULT_MAX_MINUTES)),
      ),
    );
}

export function moveHereRow(channelId: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(encodeCustomId(ACTIVATE_PREFIX, "move", channelId))
      .setStyle(ButtonStyle.Primary)
      .setLabel("Move it here"),
  );
}
