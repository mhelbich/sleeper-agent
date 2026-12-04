import { Collection } from "discord.js";
import type { SlashCommand } from "../types.js";
import { activate, deactivate, trigger } from "./session.js";
import { settings } from "./settings.js";
import { sounds } from "./sounds.js";

// Statically imported, not discovered from disk: the runtime image ships only
// the bundled dist/index.js. Add new commands here.
const modules: SlashCommand[] = [activate, deactivate, settings, sounds, trigger];

export const commands = new Collection<string, SlashCommand>(
  modules.map((command) => [command.data.name, command]),
);
