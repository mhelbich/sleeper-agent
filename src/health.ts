import { writeFile } from "node:fs/promises";

// One timer for both health signals (docs/adr/0004): while the gateway is ready, touch a file
// the Docker health check reads, and check in with GlitchTip's heartbeat monitor. A lost
// gateway or a blocked event loop stops both.

export const HEALTH_FILE = "/tmp/healthy";
const INTERVAL_MS = 60_000;
const PING_TIMEOUT_MS = 10_000;

export interface HealthDeps {
  isReady: () => boolean;
  touch: () => Promise<void>;
  /** Null when no heartbeat URL is configured. */
  ping: (() => Promise<Response>) | null;
  warn: (message: string, error?: unknown) => void;
}

/** One check-in. Never throws: GlitchTip being unreachable isn't the bot's error. */
export async function healthTick(deps: HealthDeps): Promise<void> {
  if (!deps.isReady()) return;
  try {
    await deps.touch();
  } catch (error) {
    deps.warn("Couldn't write the health file:", error);
  }
  if (!deps.ping) return;
  try {
    const response = await deps.ping();
    if (!response.ok) deps.warn(`Heartbeat check-in answered ${response.status}`);
  } catch (error) {
    deps.warn("Heartbeat check-in failed:", error);
  }
}

export function startHealth(isReady: () => boolean): () => void {
  const url = process.env.BOT_HEARTBEAT_URL || null;
  const deps: HealthDeps = {
    isReady,
    touch: () => writeFile(HEALTH_FILE, new Date().toISOString()),
    ping: url
      ? () => fetch(url, { method: "POST", signal: AbortSignal.timeout(PING_TIMEOUT_MS) })
      : null,
    warn: (message, error) => console.warn(message, error ?? ""),
  };
  void healthTick(deps);
  const timer = setInterval(() => void healthTick(deps), INTERVAL_MS);
  return () => clearInterval(timer);
}
