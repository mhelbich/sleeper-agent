import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  escapeMarkdown,
  MediaGalleryBuilder,
  TextDisplayBuilder,
} from "discord.js";
import type { SessionState } from "../core/session.js";
import { sessionView } from "../core/view.js";
import type { SessionView, ViewSound } from "../core/view.js";
import { encodeCustomId } from "../discord/custom-id.js";
import { RARITY_COLORS, rarityIcon } from "../discord/rarity.js";
import { ACCENT, ACCENT_DORMANT } from "../discord/ui.js";

export const SESSION_PREFIX = "sess";

const ENDED_ACCENT = 0x2b2d31;

/** The summary's timeline image (src/timeline/), attached to the message under this name. */
export const TIMELINE_FILE = "timeline.png";

/**
 * The card's colour: dormant is always grey; otherwise the rarest tier played so far, once that's
 * above Common; else the usual active/ended colour.
 */
function accentFor(view: SessionView): number {
  if (view.tone === "dormant") return ACCENT_DORMANT;
  if (view.rarest && view.rarest !== "common") return RARITY_COLORS[view.rarest];
  return view.tone === "active" ? ACCENT : ENDED_ACCENT;
}

/**
 * The session message's components (Components V2). Names are escaped here (S2). `timeline`:
 * show the attached TIMELINE_FILE under the text (the caller attaches it).
 */
export function renderSession(
  sessionId: string,
  state: SessionState,
  sounds: ReadonlyMap<string, ViewSound>,
  now: number,
  timeline = false,
): (ContainerBuilder | ActionRowBuilder<ButtonBuilder>)[] {
  const escaped = new Map(
    [...sounds].map(([id, sound]) => [id, { ...sound, name: escapeMarkdown(sound.name) }]),
  );
  const view = sessionView(state, escaped, rarityIcon, now);
  const accent = accentFor(view);
  const container = new ContainerBuilder()
    .setAccentColor(accent)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### ${view.title}\n${view.lines.join("\n")}`),
    );
  if (timeline) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems((item) =>
        item.setURL(`attachment://${TIMELINE_FILE}`).setDescription("When each sound played"),
      ),
    );
  }
  if (!view.controls) return [container];
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(encodeCustomId(SESSION_PREFIX, "edit", sessionId))
      .setStyle(ButtonStyle.Secondary)
      .setLabel("Edit"),
    new ButtonBuilder()
      .setCustomId(encodeCustomId(SESSION_PREFIX, "stop", sessionId))
      .setStyle(ButtonStyle.Secondary)
      .setLabel("Deactivate"),
  );
  return [container, row];
}
