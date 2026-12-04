import type { ComponentHandler } from "../types.js";
import { activateHandler, sessionHandler } from "./session.js";
import { settingsHandler } from "./settings.js";
import { soundsHandler } from "./sounds.js";

// Routed by customId prefix (discord/custom-id.ts). Add new handlers here.
const handlers: ComponentHandler[] = [
  soundsHandler,
  activateHandler,
  sessionHandler,
  settingsHandler,
];

export const components = new Map(handlers.map((handler) => [handler.prefix, handler]));
