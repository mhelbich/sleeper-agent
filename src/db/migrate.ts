import { resolve } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

// Runs only from the deploy pipeline (the `migrate` compose service), never from the bot's
// entrypoint: two processes would race on every deploy. The SQL lives in `drizzle/` at the
// working directory: the repo root from source, /app in the image (docker/Dockerfile).
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

const migrationsFolder = resolve("drizzle");
// onnotice: drizzle's "schema/table already exists, skipping" notices on every rerun are noise.
const client = postgres(databaseUrl, { max: 1, onnotice: () => {} });
await migrate(drizzle(client), { migrationsFolder });
await client.end();
console.log(`Migrations applied from ${migrationsFolder}`);
