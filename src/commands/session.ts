import { MessageFlags, SlashCommandBuilder } from "discord.js";
import type { ButtonInteraction, ChatInputCommandInteraction, GuildMember } from "discord.js";
import { app, sessions } from "../app.js";
import { settingsVersion } from "../core/session.js";
import type { SessionState } from "../core/session.js";
import { lastSettings } from "../db/sessions.js";
import { listSounds } from "../db/sounds.js";
import { channelProblem } from "../discord/permissions.js";
import { answer, card } from "../discord/ui.js";
import { activateModal, editModal, moveHereRow } from "../session/activate-ui.js";
import type { SlashCommand } from "../types.js";
import { canManage } from "./settings.js";

export const activate: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("activate")
    .setDescription("Wake the agent in your voice channel")
    .setContexts(0),

  async execute(interaction) {
    if (!interaction.inCachedGuild()) return;
    const channel = interaction.member.voice.channel;
    if (!channel) return answer(interaction, "Join a voice channel first.");
    const problem = channelProblem(channel, interaction.guild.members.me!);
    if (problem) return answer(interaction, problem);

    const running = sessions().get(interaction.guildId);
    if (running) {
      // Already here: /activate opens the edit form instead (being in the channel allows it).
      if (running.state.channelId === channel.id) return showEditForm(interaction, running);
      // One session per guild: offer to move it instead (only the asker sees this).
      await interaction.reply({
        components: [
          card(
            `The agent is active in <#${running.state.channelId}>. Move it to ${channel.toString()}?`,
          ),
          moveHereRow(channel.id),
        ],
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
      });
      return;
    }

    const { db } = app();
    const library = await listSounds(db, interaction.guildId);
    if (library.length === 0) {
      return answer(
        interaction,
        "There are no sounds yet. A manager can add one with `/sounds add`.",
      );
    }
    await interaction.showModal(
      activateModal(channel.id, library, await lastSettings(db, interaction.guildId)),
    );
  },
};

/** The running session's settings form, prefilled with what it plays now. */
export async function showEditForm(
  interaction: ChatInputCommandInteraction<"cached"> | ButtonInteraction<"cached">,
  running: { id: string; state: SessionState },
): Promise<void> {
  const library = await listSounds(app().db, interaction.guildId);
  if (library.length === 0) {
    return answer(
      interaction,
      "The library is empty. A manager can add sounds with `/sounds add`.",
    );
  }
  await interaction.showModal(
    editModal(running.id, settingsVersion(running.state), library, running.state.settings),
  );
}

/** Deactivating and editing: anyone in the session's voice channel, or a manager (S8). */
export async function mayControl(member: GuildMember, channelId: string): Promise<boolean> {
  return member.voice.channelId === channelId || (await canManage(member));
}

async function stop(interaction: ChatInputCommandInteraction<"cached">) {
  const running = sessions().get(interaction.guildId);
  if (!running) return answer(interaction, "The agent isn't active.");
  if (!(await mayControl(interaction.member, running.state.channelId))) {
    return answer(interaction, `Only people in <#${running.state.channelId}> can deactivate it.`);
  }
  await sessions().dispatch(interaction.guildId, { type: "deactivate", now: Date.now() });
  await answer(interaction, "Deactivated.");
}

export const deactivate: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName("deactivate")
    .setDescription("Send the agent home")
    .setContexts(0),
  async execute(interaction) {
    if (!interaction.inCachedGuild()) return;
    await stop(interaction);
  },
};

/** Dev only: play a sound now, picked like the timer would. */
export const trigger: SlashCommand = {
  devOnly: true,
  data: new SlashCommandBuilder()
    .setName("trigger")
    .setDescription("Dev: play a sound now")
    .setContexts(0),
  async execute(interaction) {
    if (!interaction.inCachedGuild()) return;
    if (!sessions().get(interaction.guildId)) return answer(interaction, "No active session.");
    // Reply first: playing can wait for the voice connection, past Discord's 3 s for a reply.
    await answer(interaction, "Triggered.");
    await sessions().playNow(interaction.guildId);
  },
};
