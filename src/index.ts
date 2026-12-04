// First: sets up error tracking before anything else is loaded.
import { captureError, flushErrors } from "./sentry.js";
import { app, setApp } from "./app.js";
import { ImportQueue } from "./audio/queue.js";
import { createClient } from "./client.js";
import { createDb } from "./db/client.js";
import { loadEvents } from "./events/index.js";
import { startHealth } from "./health.js";
import { initTimeline } from "./timeline/png.js";
import { Events } from "discord.js";

const database = createDb();
setApp({
  db: database.db,
  // S4: one import at a time across the bot, up to 5 waiting, 30 s per user.
  imports: new ImportQueue({ maxWaiting: 5, cooldownMs: 30_000 }),
  sessions: null,
});

// The summary's timeline renderer and fonts: loaded now, so a broken image shows up in error
// tracking right after a deploy. Not fatal: summaries then go out without the image.
initTimeline().catch((error: unknown) =>
  captureError("Loading the timeline renderer failed:", error),
);

const client = createClient();
loadEvents(client);

// Docker health file + GlitchTip heartbeat, from the first ready on (docs/adr/0004).
let stopHealth = () => {};
client.once(Events.ClientReady, () => {
  stopHealth = startHealth(() => client.isReady());
});

let shuttingDown = false;

// Compose SIGKILLs 10 s after SIGTERM; whatever still hangs is cut off before that.
const HARD_DEADLINE_MS = 9_000;

async function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down...`);
  setTimeout(() => {
    console.error("Shutdown deadline passed, exiting.");
    process.exit(1);
  }, HARD_DEADLINE_MS).unref();

  stopHealth();
  try {
    // Bank listening time and leave voice; the next boot restores the sessions.
    await app().sessions?.suspendAll();
    await client.destroy();
    await database.close();
  } catch (error) {
    captureError("Shutdown failed:", error);
  } finally {
    await flushErrors();
    process.exit(0);
  }
}

process.on("SIGTERM", (signal) => void shutdown(signal));
process.on("SIGINT", (signal) => void shutdown(signal));

// After the handlers: a deploy can stop the bot while login is still pending.
await client.login(process.env.DISCORD_TOKEN);
