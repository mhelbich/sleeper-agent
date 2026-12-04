// S6: error reports must not carry secrets. Applied to every Sentry event and breadcrumb before
// it leaves the process. Pattern-based, plus the exact values of the secret env vars.

const PATTERNS: [RegExp, string][] = [
  // Bot tokens: base64 user id, timestamp, HMAC.
  [/[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,40}/g, "[bot-token]"],
  // Interaction tokens live in webhook URLs (/webhooks/<application id>/<token>) and in the
  // reply's callback URL (/interactions/<interaction id>/<token>/callback).
  [/(\/(?:webhooks|interactions)\/\d+\/)[A-Za-z\d_.-]{20,}/g, "$1[interaction-token]"],
  // Attachment links are signed (?ex=&is=&hm=) and point at user uploads.
  [
    /https?:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/(?:ephemeral-)?attachments\/[^\s"'<>)]+/g,
    "[attachment-url]",
  ],
  // Credentials in connection strings.
  [/(postgres(?:ql)?:\/\/)[^@\s"']+@/g, "$1[credentials]@"],
];

/** Replaces secrets in one string. `secrets` are exact values (env vars) to remove too. */
export function scrubString(value: string, secrets: readonly string[] = []): string {
  let out = value;
  for (const secret of secrets) {
    if (secret.length >= 8) out = out.split(secret).join("[secret]");
  }
  for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

/** Deep copy of `value` with every string scrubbed. Cycles are cut, not followed. */
export function scrubDeep<T>(value: T, secrets: readonly string[] = []): T {
  // Ancestors only: an object referenced twice (not a cycle) is copied both times.
  const path = new Set<object>();
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") return scrubString(node, secrets);
    if (node === null || typeof node !== "object") return node;
    if (path.has(node)) return "[circular]";
    path.add(node);
    try {
      if (Array.isArray(node)) return node.map(walk);
      return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, walk(child)]));
    } finally {
      path.delete(node);
    }
  };
  return walk(value) as T;
}

/** The secret env values present in this process. */
export function envSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  return [env.DISCORD_TOKEN, env.DATABASE_URL, env.BOT_HEARTBEAT_URL].filter(
    (value): value is string => Boolean(value),
  );
}
