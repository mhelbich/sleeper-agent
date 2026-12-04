import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Db } from "./client.js";
import * as schema from "./schema.js";

/**
 * An in-process Postgres (PGlite) with the real migrations applied. Not the exact Postgres 16
 * server we run in prod — the image smoke test runs the migrations against that.
 */
export async function createTestDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: resolve("drizzle") });
  return { db: db as unknown as Db, close: () => client.close() };
}
