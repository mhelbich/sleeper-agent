import type {
  ChatInputCommandInteraction,
  ClientEvents,
  MessageComponentInteraction,
  ModalSubmitInteraction,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
  SlashCommandBuilder,
} from "discord.js";

export interface SlashCommand {
  data: SlashCommandBuilder | SlashCommandOptionsOnlyBuilder | SlashCommandSubcommandsOnlyBuilder;
  /** Registered only to DISCORD_DEV_GUILD_ID and refused everywhere else. */
  devOnly?: boolean;
  execute: (interaction: ChatInputCommandInteraction) => Promise<void>;
}

// Loosened to `any[]`: a heterogeneous registry can't carry each event's own
// ClientEvents[K] tuple. Individual event files keep full parameter types.
export interface BotEvent {
  name: keyof ClientEvents;
  once?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- see comment above
  execute: (...args: any[]) => void | Promise<void>;
}

/**
 * Handles every button, select and modal whose customId starts with `prefix:` (see
 * discord/custom-id.ts). Stateless: everything a handler needs is in `args` (untrusted) or in
 * Postgres, so components keep working across restarts.
 */
export interface ComponentHandler {
  prefix: string;
  execute: (
    interaction: MessageComponentInteraction | ModalSubmitInteraction,
    args: string[],
  ) => Promise<void>;
}
