import { drizzle } from "drizzle-orm/postgres-js";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import postgres from "postgres";
import * as schema from "./schema.js";

/**
 * Any Drizzle Postgres database with this schema: postgres-js in the bot, PGlite in tests.
 * Repository functions take this, never a concrete driver.
 */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

/**
 * The bot's pool. The prod Postgres instance is shared with other projects, so stay far below
 * its max_connections; one bot process needs very few.
 */
export function createDb(databaseUrl = process.env.DATABASE_URL) {
  if (!databaseUrl) throw new Error("DATABASE_URL is not set");
  const client = postgres(databaseUrl, { max: 5 });
  return { db: drizzle(client, { schema }) as Db, close: () => client.end({ timeout: 5 }) };
}
