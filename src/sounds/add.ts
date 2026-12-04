import { escapeMarkdown, MessageFlags } from "discord.js";
import type { ChatInputCommandInteraction } from "discord.js";
import { app } from "../app.js";
import { downloadAttachment } from "../audio/download.js";
import { importSound } from "../audio/import.js";
import { ImportError } from "../audio/process.js";
import { QueueRefusal } from "../audio/queue.js";
import { downloadFromSource, MAX_URL_AUDIO_BYTES } from "../audio/url-import.js";
import type { Downloaded } from "../audio/url-import.js";
import { canManage } from "../commands/settings.js";
import { parseSeconds, parseSoundName, parseSoundUrl } from "../core/input.js";
import { isRarity } from "../core/rarity.js";
import { getGuildSettings } from "../db/guild-settings.js";
import { addSound, listSounds, MAX_SOUNDS_PER_GUILD } from "../db/sounds.js";
import { rarityLabel } from "../discord/rarity.js";
import { answer } from "../discord/ui.js";
import { logEvent } from "../log.js";

// `/sounds add file` and `/sounds add link`: one import path for both. Option values are user
// input like any form field: parsed and checked here, the link reduced to a site + ID (S9).

/** `/sounds add file|link`. Managers only; checked here, Discord doesn't know our manager role. */
export async function addFromCommand(
  interaction: ChatInputCommandInteraction<"cached">,
  kind: "file" | "link",
): Promise<void> {
  if (!(await canManage(interaction.member))) {
    return answer(interaction, "Only managers can add sounds.");
  }
  const { db, imports } = app();
  if ((await listSounds(db, interaction.guildId)).length >= MAX_SOUNDS_PER_GUILD) {
    return answer(
      interaction,
      `The library is full (${MAX_SOUNDS_PER_GUILD} sounds). Delete one first via \`/sounds list\`.`,
    );
  }

  const options = interaction.options;
  const name = parseSoundName(options.getString("name", true));
  const start = parseSeconds(options.getString("start") ?? "", "Start");
  const end = parseSeconds(options.getString("end") ?? "", "End");
  for (const parsed of [name, start, end]) {
    if (!parsed.ok) return answer(interaction, parsed.error);
  }
  if (!name.ok || !start.ok || !end.ok) return;
  // A choice option, but still untrusted input.
  const rarity = options.getString("rarity") ?? "common";
  if (!isRarity(rarity)) return answer(interaction, "That isn't a rarity.");

  let download: () => Promise<Downloaded>;
  let source: "upload" | "youtube" | "myinstants";
  if (kind === "file") {
    const file = options.getAttachment("file", true);
    download = async () => ({ audio: await downloadAttachment(file.url, file.size) });
    source = "upload";
  } else {
    // Untrusted (S9): only the site and the video/sound ID survive parsing.
    const link = parseSoundUrl(options.getString("url", true));
    if (!link.ok) return answer(interaction, link.error);
    download = () => downloadFromSource(link.value);
    source = link.value.kind;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const { maxSoundMs } = await getGuildSettings(db, interaction.guildId);
  try {
    const result = await imports.run(interaction.user.id, async () => {
      const input = await download();
      const trimStartMs = start.value ?? input.startMs;
      const imported = await importSound(input.audio, {
        maxDurationMs: maxSoundMs,
        ...(kind === "link" && { maxInputBytes: MAX_URL_AUDIO_BYTES }),
        ...(trimStartMs !== undefined && { trimStartMs }),
        ...(end.value !== undefined && { trimEndMs: end.value }),
      });
      const added = await addSound(db, {
        guildId: interaction.guildId,
        name: name.value,
        durationMs: imported.durationMs,
        audio: imported.audio,
        uploadedBy: interaction.user.id,
        rarity,
      });
      return { added, audio: imported.audio, cut: imported.cut };
    });

    if (!result.added.ok) {
      await interaction.editReply(
        result.added.reason === "duplicate"
          ? `There's already a sound called "${escapeMarkdown(name.value)}".`
          : "The library is full. Delete a sound first via `/sounds list`.",
      );
      return;
    }
    const sound = result.added.sound;
    logEvent("sound.add", {
      guildId: interaction.guildId,
      soundId: sound.id,
      source,
      durationMs: sound.durationMs,
      bytes: result.audio.length,
      rarity,
      // Whether people use the trim options at all.
      start: start.value !== undefined,
      end: end.value !== undefined,
    });
    const cutNote = result.cut
      ? `\n-# Cut to ${maxSoundMs / 1000} s, the max length on this server. To keep a different part, delete it and add it again with \`start:\`.`
      : "";
    await interaction.editReply({
      content: `Added **${escapeMarkdown(sound.name)}** (${rarityLabel(sound.rarity)}, ${(sound.durationMs / 1000).toFixed(1)} s). This is how it sounds:${cutNote}`,
      files: [{ attachment: result.audio, name: "sound.ogg" }],
    });
  } catch (error) {
    if (error instanceof ImportError || error instanceof QueueRefusal) {
      logEvent("sound.add.refused", { guildId: interaction.guildId, reason: error.reason });
      await interaction.editReply(error.message);
      return;
    }
    throw error;
  }
}
