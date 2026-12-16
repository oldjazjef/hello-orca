import { formatDateTime as formatLocalDateTime, formatNumber, t } from "../i18n/i18n";

/** Uptime as «2 d 3 h 4 min» or «45 s» for short periods. */
export function formatUptime(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const parts: string[] = [];
  if (days > 0) {
    parts.push(t("admin.unit.days", { count: days }));
  }
  if (days > 0 || hours > 0) {
    parts.push(t("admin.unit.hours", { count: hours }));
  }
  if (days > 0 || hours > 0 || minutes > 0) {
    parts.push(t("admin.unit.minutes", { count: minutes }));
  }
  return parts.length > 0 ? parts.join(" ") : t("admin.unit.seconds", { count: totalSeconds });
}

/** Duration of a job: «850 ms», «12 s» or «3 min 5 s»; `–` when unknown. */
export function formatDuration(milliseconds: number | null): string {
  if (milliseconds === null) {
    return "–";
  }
  if (milliseconds < 1000) {
    return `${String(milliseconds)} ms`;
  }
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 60) {
    return t("admin.unit.seconds", { count: seconds });
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${t("admin.unit.minutes", { count: minutes })} ${t("admin.unit.seconds", { count: seconds % 60 })}`;
  }
  return `${t("admin.unit.hours", { count: Math.floor(minutes / 60) })} ${t("admin.unit.minutes", { count: minutes % 60 })}`;
}

/** Data size in bytes as «12.4 MB» (steps of 1024); `–` when unknown. */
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
  return unit === 0 ? `${String(bytes)} B` : `${formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${units[unit] ?? "B"}`;
}

/** A point in time in the active language; `–` when unknown. */
export function formatDateTime(iso: string | null): string {
  return iso === null ? "–" : formatLocalDateTime(iso, { dateStyle: "short", timeStyle: "medium" });
}
