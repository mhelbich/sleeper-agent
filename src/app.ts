import type { ImportQueue } from "./audio/queue.js";
import type { Db } from "./db/client.js";
import type { SessionManager } from "./session/manager.js";

// The long-lived services, wired in index.ts. Commands read them through `app()`.

export interface App {
  db: Db;
  imports: ImportQueue;
  /** Null until the client is ready (the manager needs the logged-in client). */
  sessions: SessionManager | null;
}

let current: App | null = null;

export function setApp(value: App): void {
  current = value;
}

export function app(): App {
  if (!current) throw new Error("app() used before index.ts wired it");
  return current;
}

/** The session manager; interactions only arrive after ready, so it exists by then. */
export function sessions(): SessionManager {
  const manager = app().sessions;
  if (!manager) throw new Error("Session manager not ready yet");
  return manager;
}
