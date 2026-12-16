import type { ScheduleEntry } from "@orca/protocol";

/** The time of `now` in the time zone: date (`2026-12-09`), hour, minute and weekday (0 = Sunday). */
export function zonedParts(now: Date, timeZone: string): { readonly date: string; readonly hour: number; readonly minute: number; readonly weekday: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? "";
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return {
    date: `${value("year")}-${value("month")}-${value("day")}`,
    hour: Number(value("hour")),
    minute: Number(value("minute")),
    weekday: Math.max(0, weekdays.indexOf(value("weekday"))),
  };
}

/**
 * The time-window key in which an entry is currently due; `undefined` if it is not due now. An
 * entry starts at most once per key (hour or day), even if the server checks several times or went down in between:
 * as soon as the server is back and the time of day has passed, it starts the entry once.
 */
export function dueSlot(entry: ScheduleEntry, now: Date): string | undefined {
  const at = zonedParts(now, entry.timezone);
  const { repeat } = entry;
  switch (repeat.every) {
    case "hour":
      return at.minute >= repeat.minute ? `${at.date}T${String(at.hour).padStart(2, "0")}` : undefined;
    case "day":
      return at.hour * 60 + at.minute >= repeat.hour * 60 + repeat.minute ? at.date : undefined;
    case "week":
      return at.weekday === repeat.weekday && at.hour * 60 + at.minute >= repeat.hour * 60 + repeat.minute ? at.date : undefined;
  }
}
