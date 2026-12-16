/** Timestamp for the API: ISO-8601 in UTC. */
export function toIso(date: Date): string {
  return date.toISOString();
}

/** Time in UTC for chat messages: "15:04 UTC", on a different day than `now` with the date: "12/9 15:04 UTC". */
export function formatUtcClock(date: Date, now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const clock = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
  const sameDay = date.getUTCFullYear() === now.getUTCFullYear() && date.getUTCMonth() === now.getUTCMonth() && date.getUTCDate() === now.getUTCDate();
  return sameDay ? clock : `${String(date.getUTCDate())}.${String(date.getUTCMonth() + 1)}. ${clock}`;
}
