import { Events } from "discord.js";
import type { Interaction } from "discord.js";
import { commands } from "../commands/index.js";
import { components } from "../components/index.js";
import { decodeCustomId } from "../discord/custom-id.js";
import { answer } from "../discord/ui.js";
import type { RepliableInteraction } from "../discord/ui.js";
import { captureError } from "../sentry.js";
import type { BotEvent } from "../types.js";

async function fail(interaction: RepliableInteraction, what: string, error: unknown) {
  captureError(`${what} failed:`, error);
  await answer(interaction, "Something went wrong.").catch(() => undefined);
}

export default {
  name: Events.InteractionCreate,
  async execute(interaction: Interaction) {
    if (interaction.isChatInputCommand()) {
      const command = commands.get(interaction.commandName);
      if (!command) return;
      if (command.devOnly && interaction.guildId !== process.env.DISCORD_DEV_GUILD_ID) {
        await answer(interaction, "That command only works on the dev server.");
        return;
      }
      try {
        await command.execute(interaction);
      } catch (error) {
        await fail(interaction, `Command /${interaction.commandName}`, error);
      }
      return;
    }

    if (interaction.isMessageComponent() || interaction.isModalSubmit()) {
      const { prefix, args } = decodeCustomId(interaction.customId);
      const handler = components.get(prefix);
      if (!handler) return;
      try {
        await handler.execute(interaction, args);
      } catch (error) {
        await fail(interaction, `Component ${prefix}`, error);
      }
    }
  },
} satisfies BotEvent;
