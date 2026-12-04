// The session summary as plain data, styled like the video titles:
// "3h 12m of silence occasionally broken by Vine Boom", counts kept out of the title so it
// reads exactly like the videos (they go in a line below). Rendering (Components V2,
// Markdown escaping of sound names) happens in the Discord layer.

export interface SoundCount {
  soundId: string;
  /** Display name; the Discord layer passes it already escaped. */
  name: string;
  count: number;
}

/** How many sounds the title names before "and N more". */
const TITLE_SOUNDS = 3;

/** "3h 12m", "45m", "under a minute". Only whole minutes count. */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.floor(Math.max(ms, 0) / 60_000);
  if (totalMinutes === 0) return "under a minute";
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

/** Most played first; ties alphabetically, so the output is stable. Drops zero counts. */
export function sortCounts(counts: readonly SoundCount[]): SoundCount[] {
  return counts
    .filter((entry) => entry.count > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** "1 time", "7 times". */
export function times(count: number): string {
  return count === 1 ? "1 time" : `${count} times`;
}

function joinNames(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

export function summaryTitle(listenedMs: number, counts: readonly SoundCount[]): string {
  const sorted = sortCounts(counts);
  const silence = `${formatDuration(listenedMs)} of silence occasionally broken by`;
  if (sorted.length === 0) return `${silence} nothing`;

  const named = sorted.slice(0, TITLE_SOUNDS).map((entry) => entry.name);
  const rest = sorted.length - named.length;
  if (rest > 0) named.push(`${rest} more`);
  return `${silence} ${joinNames(named)}`;
}
