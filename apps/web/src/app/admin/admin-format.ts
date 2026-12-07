/** Laufzeit als «2 Tg. 3 Std. 4 Min.» bzw. «45 Sek.» für kurze Zeiträume. */
export function formatUptime(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) {
    parts.push(`${String(days)} Tg.`);
  }
  if (days > 0 || hours > 0) {
    parts.push(`${String(hours)} Std.`);
  }
  if (days > 0 || hours > 0 || minutes > 0) {
    parts.push(`${String(minutes)} Min.`);
  }
  return parts.length > 0 ? parts.join(" ") : `${String(totalSeconds)} Sek.`;
}

/** Dauer eines Jobs: «850 ms», «12 Sek.» oder «3 Min. 5 Sek.»; `–` ohne Angabe. */
export function formatDuration(milliseconds: number | null): string {
  if (milliseconds === null) {
    return "–";
  }
  if (milliseconds < 1000) {
    return `${String(milliseconds)} ms`;
  }
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 60) {
    return `${String(seconds)} Sek.`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${String(minutes)} Min. ${String(seconds % 60)} Sek.`;
  }
  return `${String(Math.floor(minutes / 60))} Std. ${String(minutes % 60)} Min.`;
}

/** Datenmenge in Byte als «12.4 MB» (1024er-Schritte); `–` ohne Angabe. */
export function formatBytes(bytes: number | null): string {
  if (bytes === null) {
    return "–";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${String(bytes)} B` : `${value.toFixed(1)} ${units[unit] ?? "B"}`;
}

/** Zeitpunkt im Schweizer Format; `–` ohne Angabe. */
export function formatDateTime(iso: string | null): string {
  return iso === null ? "–" : new Date(iso).toLocaleString("de-CH", { dateStyle: "short", timeStyle: "medium" });
}
