// Component customIds are `prefix:arg:arg…`: the prefix picks the handler (components/index.ts),
// the args carry the state, so buttons keep working across restarts. Never use component
// collectors. Args are untrusted input (S3): handlers re-check everything against the guild.

const SEPARATOR = ":";
const MAX_LENGTH = 100;

export function encodeCustomId(prefix: string, ...args: (string | number)[]): string {
  const parts = [prefix, ...args.map(String)];
  for (const part of parts) {
    if (part.includes(SEPARATOR)) {
      throw new Error(`customId part "${part}" must not contain "${SEPARATOR}"`);
    }
  }
  const id = parts.join(SEPARATOR);
  if (id.length > MAX_LENGTH) {
    throw new Error(`customId "${id}" is longer than ${MAX_LENGTH} characters`);
  }
  return id;
}

export function decodeCustomId(customId: string): { prefix: string; args: string[] } {
  const [prefix = "", ...args] = customId.split(SEPARATOR);
  return { prefix, args };
}
