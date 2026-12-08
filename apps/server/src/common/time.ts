/** Zeitstempel für die API: ISO-8601 in UTC. */
export function toIso(date: Date): string {
  return date.toISOString();
}

/** Uhrzeit in UTC für Meldungen im Chat: «15:04 UTC», an einem anderen Tag als `now` mit Datum: «9.12. 15:04 UTC». */
export function formatUtcClock(date: Date, now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const clock = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
  const sameDay = date.getUTCFullYear() === now.getUTCFullYear() && date.getUTCMonth() === now.getUTCMonth() && date.getUTCDate() === now.getUTCDate();
  return sameDay ? clock : `${String(date.getUTCDate())}.${String(date.getUTCMonth() + 1)}. ${clock}`;
}
