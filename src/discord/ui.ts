import { ContainerBuilder, MessageFlags, TextDisplayBuilder } from "discord.js";
import type {
  ChatInputCommandInteraction,
  InteractionReplyOptions,
  MessageComponentInteraction,
  ModalSubmitInteraction,
} from "discord.js";

// Bot messages are Components V2 cards. A V2 message carries the IsComponentsV2 flag and may not
// have `content` or `embeds`. Nothing ever pings: the client sets allowedMentions to none (S2).

export const ACCENT = 0x5865f2;
export const ACCENT_DORMANT = 0x4f545c;

export type RepliableInteraction =
  ChatInputCommandInteraction | MessageComponentInteraction | ModalSubmitInteraction;

export function card(markdown: string, accent = ACCENT): ContainerBuilder {
  return new ContainerBuilder()
    .setAccentColor(accent)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(markdown));
}

/** A private one-line answer (errors, confirmations). */
export function notice(markdown: string): InteractionReplyOptions & { flags: number } {
  return {
    components: [card(markdown)],
    flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
  };
}

/** Replies, or follows up if the interaction was already answered. */
export async function answer(interaction: RepliableInteraction, markdown: string): Promise<void> {
  const options = notice(markdown);
  if (interaction.deferred || interaction.replied) {
    await interaction.followUp(options);
  } else {
    await interaction.reply(options);
  }
}
