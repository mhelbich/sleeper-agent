import { MessageFlags } from "discord.js";
import type { ModalSubmitInteraction } from "discord.js";
import { app, sessions } from "../app.js";
import { parseInterval } from "../core/input.js";
import type { Parsed } from "../core/input.js";
import type { SessionSettings } from "../core/session.js";
import { listSounds } from "../db/sounds.js";
import { channelProblem } from "../discord/permissions.js";
import { answer } from "../discord/ui.js";
import { mayControl, showEditForm } from "../commands/session.js";
import { ACTIVATE_PREFIX, staleEdit } from "../session/activate-ui.js";
import { SESSION_PREFIX } from "../session/render.js";
import type { ComponentHandler } from "../types.js";

// act:form:<channelId> (modal) · act:move:<channelId> (button)
// sess:stop:<sessionId> · sess:edit:<sessionId> (buttons) · sess:form:<sessionId>:<version> (modal)
// Channel and session IDs come from customIds: untrusted. Each is looked up in this guild only.

export const activateHandler: ComponentHandler = {
  prefix: ACTIVATE_PREFIX,
  async execute(interaction, [action, channelId = ""]) {
    if (!interaction.inCachedGuild()) return;
    const channel = interaction.guild.channels.cache.get(channelId);
    if (!channel?.isVoiceBased()) return answer(interaction, "That voice channel is gone.");
    const problem = channelProblem(channel, interaction.guild.members.me!);
    if (problem) return answer(interaction, problem);

    if (action === "move" && interaction.isButton()) {
      if (interaction.member.voice.channelId !== channel.id) {
        return answer(interaction, `Join ${channel.toString()} first.`);
      }
      if (!sessions().get(interaction.guildId))
        return answer(interaction, "The agent isn't active anymore.");
      sessions().moveTo(channel);
      return answer(interaction, `Moving to ${channel.toString()}…`);
    }

    if (action !== "form" || !interaction.isModalSubmit()) return;

    const form = await readSettingsForm(interaction);
    if (!form.ok) return answer(interaction, form.error);

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await sessions().start(channel, form.value);
    await interaction.editReply(result.ok ? "🤫 Activated." : result.error);
  },
};

export const sessionHandler: ComponentHandler = {
  prefix: SESSION_PREFIX,
  async execute(interaction, [action, sessionId = "", version = ""]) {
    if (!interaction.inCachedGuild()) return;
    const running = sessions().get(interaction.guildId);
    // A button on an old message must not touch a newer session.
    if (!running || running.id !== sessionId) {
      return answer(interaction, "That session already ended.");
    }
    if (!(await mayControl(interaction.member, running.state.channelId))) {
      const verb = action === "stop" ? "deactivate" : "edit";
      return answer(interaction, `Only people in <#${running.state.channelId}> can ${verb} it.`);
    }

    if (action === "stop" && interaction.isButton()) {
      await interaction.deferUpdate();
      await sessions().dispatch(interaction.guildId, { type: "deactivate", now: Date.now() });
      return;
    }

    if (action === "edit" && interaction.isButton()) return showEditForm(interaction, running);

    if (action === "form" && interaction.isModalSubmit()) {
      const form = await readSettingsForm(interaction);
      if (!form.ok) return answer(interaction, form.error);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      // A garbled version (NaN) never matches, so it reads as stale: harmless.
      const result = await sessions().changeSettings(
        interaction.guildId,
        sessionId,
        Number.parseInt(version, 10),
        form.value,
        interaction.user.id,
      );
      if (result.ok) {
        await interaction.editReply("Saved.");
      } else if ("stale" in result) {
        await interaction.editReply(staleEdit(sessionId, result.stale, result.names));
      } else {
        await interaction.editReply(result.error);
      }
    }
  },
};

/** The sounds and gaps from the activate/edit form, checked. */
async function readSettingsForm(
  interaction: ModalSubmitInteraction<"cached">,
): Promise<Parsed<SessionSettings>> {
  const interval = parseInterval(
    interaction.fields.getTextInputValue("min"),
    interaction.fields.getTextInputValue("max"),
  );
  if (!interval.ok) return interval;
  // Only IDs that exist in this guild's library survive (S3).
  const library = new Set((await listSounds(app().db, interaction.guildId)).map((s) => s.id));
  const soundIds = interaction.fields
    .getStringSelectValues("sounds")
    .filter((id) => library.has(id));
  if (soundIds.length === 0) return { ok: false, error: "Pick at least one sound." };
  return { ok: true, value: { soundIds, interval: interval.value } };
}
