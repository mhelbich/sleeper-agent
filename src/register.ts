import { REST, Routes } from "discord.js";
import { commands } from "./commands/index.js";

// Standalone — run manually. Never call this from index.ts: restart loops would rate-limit the
// application. The app is always whichever the token belongs to.
//
// Self-hosting: `docker compose run --rm bot node dist/register.js` (the image's bundle):
// DISCORD_TOKEN's app, globally.
// `pnpm register`: the app in .env, which is the dev app (CLAUDE.md rule 8). To
// DISCORD_DEV_GUILD_ID when set (instant), else globally.
// `pnpm register:prod`: the prod app, always globally. Its token comes only from
// PROD_DISCORD_TOKEN in the shell, never from .env.
// Dev-only commands are never registered globally. The prod app is only ever registered
// globally, so any guild-scoped commands it has are leftovers (they show up twice, with old
// options): register:prod removes them in every server the bot is in.
const prod = process.argv.includes("--prod");
const all = [...commands.values()];
const global = all.filter((command) => !command.devOnly);

async function put(rest: REST, route: `/${string}`, list: typeof all, where: string) {
  const body = list.map((command) => command.data.toJSON());
  await rest.put(route, { body });
  console.log(`Registered ${body.length} command(s) ${where}.`);
}

type App = { id: string; name: string };

function currentApp(rest: REST): Promise<App> {
  return rest.get(Routes.currentApplication()) as Promise<App>;
}

/** Every server the bot is in (paged: 200 per request). */
async function guilds(rest: REST): Promise<{ id: string; name: string }[]> {
  const found: { id: string; name: string }[] = [];
  for (;;) {
    const query = new URLSearchParams({ limit: "200" });
    if (found.length > 0) query.set("after", found.at(-1)!.id);
    const page = (await rest.get(Routes.userGuilds(), { query })) as { id: string; name: string }[];
    found.push(...page);
    if (page.length < 200) return found;
  }
}

/** Removes the app's guild-scoped commands everywhere; only global ones are current. */
async function clearGuildCommands(rest: REST, appId: string) {
  for (const guild of await guilds(rest)) {
    const route = Routes.applicationGuildCommands(appId, guild.id);
    const stale = (await rest.get(route)) as { name: string }[];
    if (stale.length === 0) continue;
    await rest.put(route, { body: [] });
    const names = stale.map((command) => `/${command.name}`).join(", ");
    console.log(`Removed ${stale.length} stale guild command(s) in ${guild.name}: ${names}.`);
  }
}

if (prod) {
  const token = process.env.PROD_DISCORD_TOKEN;
  if (!token) {
    throw new Error("Set PROD_DISCORD_TOKEN in the shell (not in .env), e.g. `read -rs ...`");
  }
  const rest = new REST().setToken(token);
  const app = await currentApp(rest);
  const devToken = process.env.DISCORD_TOKEN;
  if (devToken && (await currentApp(new REST().setToken(devToken))).id === app.id) {
    throw new Error(
      `PROD_DISCORD_TOKEN belongs to ${app.name} (${app.id}), the same app as in .env. Either ` +
        "it's the dev token, or .env holds the prod values (it must hold the dev app, CLAUDE.md " +
        "rule 8).",
    );
  }
  console.log(`Prod app: ${app.name} (${app.id})`);
  await put(rest, Routes.applicationCommands(app.id), global, "globally");
  await clearGuildCommands(rest, app.id);
} else {
  const token = process.env.DISCORD_TOKEN;
  const devGuildId = process.env.DISCORD_DEV_GUILD_ID || undefined;
  if (!token) throw new Error("DISCORD_TOKEN must be set");
  const rest = new REST().setToken(token);
  const { id: clientId, name } = await currentApp(rest);
  console.log(`App: ${name} (${clientId})`);
  if (devGuildId) {
    await put(
      rest,
      Routes.applicationGuildCommands(clientId, devGuildId),
      all,
      `to guild ${devGuildId}`,
    );
  } else {
    await put(rest, Routes.applicationCommands(clientId), global, "globally");
  }
}
