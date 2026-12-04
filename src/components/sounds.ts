import { escapeMarkdown, MessageFlags } from "discord.js";
import type { MessageComponentInteraction } from "discord.js";
import { app, sessions } from "../app.js";
import { parseSoundName } from "../core/input.js";
import { isRarity } from "../core/rarity.js";
import { deleteSound, getSound, listSounds, loadAudio, updateSound } from "../db/sounds.js";
import { canManage } from "../commands/settings.js";
import { answer } from "../discord/ui.js";
import { logEvent } from "../log.js";
import { confirmDelete, detail, editSoundModal, overview, SOUNDS_PREFIX } from "../sounds/ui.js";
import type { ComponentHandler } from "../types.js";

// snd:add (retired modal) · snd:pick (select) · snd:play:<id> · snd:edit:<id> ·
// snd:editform:<id> (modal) · snd:del:<id> · snd:delok:<id> · snd:back
// Sound IDs come from customIds: untrusted (S3). Every lookup is scoped to interaction.guildId.

export const soundsHandler: ComponentHandler = {
  prefix: SOUNDS_PREFIX,
  async execute(interaction, [action, soundId = ""]) {
    if (!interaction.inCachedGuild()) return;
    const { db } = app();
    const guildId = interaction.guildId;

    // The old /sounds add form, submitted after the switch to /sounds add file|link.
    if (action === "add" && interaction.isModalSubmit()) {
      return answer(
        interaction,
        "This form is outdated. Use `/sounds add file` or `/sounds add link`.",
      );
    }

    if (action === "pick" && interaction.isStringSelectMenu()) {
      const sound = await getSound(db, guildId, interaction.values[0] ?? "");
      if (!sound) return backToList(interaction, "That sound is gone.");
      await interaction.update(detail(sound));
      return;
    }

    if (action === "editform" && interaction.isModalSubmit()) {
      if (!(await canManage(interaction.member))) {
        return answer(interaction, "Only managers can edit sounds.");
      }
      const name = parseSoundName(interaction.fields.getTextInputValue("name"));
      if (!name.ok) return answer(interaction, name.error);
      const [rarity] = interaction.fields.getStringSelectValues("rarity");
      if (!isRarity(rarity)) return answer(interaction, "Pick a rarity.");
      // Scoped to this guild; a foreign or made-up ID comes back as "gone" (S3).
      const result = await updateSound(db, guildId, soundId, { name: name.value, rarity });
      if (!result.ok) {
        return answer(
          interaction,
          result.reason === "duplicate"
            ? `There's already a sound called "${escapeMarkdown(name.value)}".`
            : "That sound is gone.",
        );
      }
      logEvent("sound.edit", { guildId, soundId, by: interaction.user.id, rarity });
      if (interaction.isFromMessage()) {
        await interaction.update(detail(result.sound, "Saved."));
      } else {
        await answer(interaction, "Saved.");
      }
      // A running session picks with the new tier from now on and redraws its card.
      await sessions().soundUpdated(guildId, result.sound);
      return;
    }

    if (!interaction.isButton()) return;

    if (action === "back") return backToList(interaction);

    if (action === "edit") {
      if (!(await canManage(interaction.member))) {
        return answer(interaction, "Only managers can edit sounds.");
      }
      const sound = await getSound(db, guildId, soundId);
      if (!sound) return backToList(interaction, "That sound is gone.");
      await interaction.showModal(editSoundModal(sound));
      return;
    }

    if (action === "play") {
      const sound = await getSound(db, guildId, soundId);
      const audio = (await loadAudio(db, guildId, [soundId])).get(soundId);
      if (!sound || !audio) return answer(interaction, "That sound is gone.");
      // A plain (non-V2) message: Discord shows its inline audio player for attachments.
      await interaction.reply({
        content: `Preview: ${escapeMarkdown(sound.name)}`,
        files: [{ attachment: audio, name: "preview.ogg" }],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (action === "del" || action === "delok") {
      if (!(await canManage(interaction.member))) {
        return answer(interaction, "Only managers can delete sounds.");
      }
      const sound = await getSound(db, guildId, soundId);
      if (!sound) return backToList(interaction, "That sound is gone.");
      if (action === "del") {
        await interaction.update(confirmDelete(sound));
        return;
      }
      if (await deleteSound(db, guildId, soundId)) {
        logEvent("sound.delete", { guildId, soundId, by: interaction.user.id });
        // Stop playing it right away (a delete is often moderation), not at the session's end.
        await sessions().soundDeleted(guildId, soundId);
      }
      return backToList(interaction, `Deleted **${escapeMarkdown(sound.name)}**.`);
    }
  },
};

async function backToList(interaction: MessageComponentInteraction<"cached">, note?: string) {
  const list = await listSounds(app().db, interaction.guildId);
  await interaction.update(overview(list, note));
}
