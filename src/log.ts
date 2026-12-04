/** One JSON line per notable event (plays, imports, session start/end) for `docker logs`. */
export function logEvent(event: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields }));
}
