import { SCHEDULE_DEFAULT_TIMEZONE, type ScheduleTrigger } from "@orca/protocol";
import { formatDateTime, t } from "../i18n/i18n";

/** How the editor offers the repetition; everything except `interval` becomes a cron expression. */
export type RepeatMode = "hourly" | "daily" | "weekdays" | "weekly" | "monthly" | "interval" | "cron";

export const REPEAT_MODES: readonly RepeatMode[] = ["daily", "weekdays", "weekly", "monthly", "hourly", "interval", "cron"];

/** The editor's fields for the repetition. */
export interface RepeatModel {
  readonly mode: RepeatMode;
  readonly hour: number;
  readonly minute: number;
  /** 0 = Sunday, as in cron. */
  readonly weekday: number;
  readonly dayOfMonth: number;
  readonly intervalValue: number;
  readonly intervalUnit: "minutes" | "hours";
  /** Free cron expression (mode `cron`). */
  readonly cron: string;
}

export const DEFAULT_REPEAT: RepeatModel = { mode: "daily", hour: 3, minute: 0, weekday: 1, dayOfMonth: 1, intervalValue: 1, intervalUnit: "hours", cron: "0 3 * * *" };

const NUMBER = /^\d{1,2}$/;

function field(value: string | undefined, min: number, max: number): number | undefined {
  if (value === undefined || !NUMBER.test(value)) {
    return undefined;
  }
  const number = Number(value);
  return number >= min && number <= max ? number : undefined;
}

/** Recognises the presets in a trigger; anything else is shown as a free cron expression. */
export function repeatModelOf(trigger: ScheduleTrigger): RepeatModel {
  if (trigger.kind === "interval") {
    const hours = trigger.minutes % 60 === 0;
    return { ...DEFAULT_REPEAT, mode: "interval", intervalValue: hours ? trigger.minutes / 60 : trigger.minutes, intervalUnit: hours ? "hours" : "minutes", cron: DEFAULT_REPEAT.cron };
  }
  const expression = trigger.expression.trim();
  const custom: RepeatModel = { ...DEFAULT_REPEAT, mode: "cron", cron: expression };
  const parts = expression.split(/\s+/);
  if (parts.length !== 5) {
    return custom;
  }
  const [minuteText, hourText, domText, monthText, dowText] = parts;
  const minute = field(minuteText, 0, 59);
  if (minute === undefined || monthText !== "*") {
    return custom;
  }
  if (hourText === "*" && domText === "*" && dowText === "*") {
    return { ...custom, mode: "hourly", minute };
  }
  const hour = field(hourText, 0, 23);
  if (hour === undefined) {
    return custom;
  }
  if (domText === "*" && dowText === "*") {
    return { ...custom, mode: "daily", hour, minute };
  }
  if (domText === "*" && dowText === "1-5") {
    return { ...custom, mode: "weekdays", hour, minute };
  }
  const weekday = field(dowText, 0, 7);
  if (domText === "*" && weekday !== undefined) {
    return { ...custom, mode: "weekly", hour, minute, weekday: weekday % 7 };
  }
  const dayOfMonth = field(domText, 1, 31);
  if (dowText === "*" && dayOfMonth !== undefined) {
    return { ...custom, mode: "monthly", hour, minute, dayOfMonth };
  }
  return custom;
}

/** The trigger for the editor's fields. */
export function triggerOf(model: RepeatModel): ScheduleTrigger {
  const time = `${String(model.minute)} ${String(model.hour)}`;
  switch (model.mode) {
    case "hourly":
      return { kind: "cron", expression: `${String(model.minute)} * * * *` };
    case "daily":
      return { kind: "cron", expression: `${time} * * *` };
    case "weekdays":
      return { kind: "cron", expression: `${time} * * 1-5` };
    case "weekly":
      return { kind: "cron", expression: `${time} * * ${String(model.weekday)}` };
    case "monthly":
      return { kind: "cron", expression: `${time} ${String(model.dayOfMonth)} * *` };
    case "interval":
      return { kind: "interval", minutes: model.intervalUnit === "hours" ? model.intervalValue * 60 : model.intervalValue };
    case "cron":
      return { kind: "cron", expression: model.cron.trim() };
  }
}

export function repeatModeLabel(mode: RepeatMode): string {
  switch (mode) {
    case "hourly":
      return t("schedules.modes.hourly");
    case "daily":
      return t("schedules.modes.daily");
    case "weekdays":
      return t("schedules.modes.weekdays");
    case "weekly":
      return t("schedules.modes.weekly");
    case "monthly":
      return t("schedules.modes.monthly");
    case "interval":
      return t("schedules.modes.interval");
    case "cron":
      return t("schedules.modes.cron");
  }
}

/** Weekday names in the active language, Sunday first (like cron and `Date.getDay()`). */
export function weekdayNames(): readonly string[] {
  return [
    t("schedules.weekdays.sunday"),
    t("schedules.weekdays.monday"),
    t("schedules.weekdays.tuesday"),
    t("schedules.weekdays.wednesday"),
    t("schedules.weekdays.thursday"),
    t("schedules.weekdays.friday"),
    t("schedules.weekdays.saturday"),
  ];
}

function clock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** "Daily at 03:00", "Every 2 hours", "Cron 0 3 1 1,4,7,10 *" … in the active language. */
export function describeTrigger(trigger: ScheduleTrigger): string {
  const model = repeatModelOf(trigger);
  const time = clock(model.hour, model.minute);
  switch (model.mode) {
    case "hourly":
      return t("schedules.describe.hourly", { minute: String(model.minute).padStart(2, "0") });
    case "daily":
      return t("schedules.describe.daily", { time });
    case "weekdays":
      return t("schedules.describe.weekdays", { time });
    case "weekly":
      return t("schedules.describe.weekly", { day: weekdayNames()[model.weekday] ?? "", time });
    case "monthly":
      return t("schedules.describe.monthly", { day: model.dayOfMonth, time });
    case "interval":
      return model.intervalUnit === "hours"
        ? model.intervalValue === 1
          ? t("schedules.describe.everyHour")
          : t("schedules.describe.everyHours", { count: model.intervalValue })
        : t("schedules.describe.everyMinutes", { count: model.intervalValue });
    case "cron":
      return t("schedules.describe.cron", { expression: model.cron });
  }
}

/** The browser's time zone (default for new schedules). */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || SCHEDULE_DEFAULT_TIMEZONE;
  } catch {
    return SCHEDULE_DEFAULT_TIMEZONE;
  }
}

/** All IANA time zones the browser knows (for the selection); at least the given one. */
export function timeZones(current: string): readonly string[] {
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return zones.includes(current) ? zones : [current, ...zones];
}

/** Trigger plus the time zone if it differs from the browser's: "Daily at 03:00 (America/New_York)". */
export function describeSchedule(trigger: ScheduleTrigger, timezone: string): string {
  const text = describeTrigger(trigger);
  return trigger.kind === "cron" && timezone !== browserTimeZone() ? `${text} (${timezone})` : text;
}

/** "in 3 h", "in 12 min", "now" relative to `now`. */
export function untilText(iso: string, now: number): string {
  const ms = Date.parse(iso) - now;
  if (ms <= 60_000) {
    return t("schedules.time.now");
  }
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) {
    return t("schedules.time.inMinutes", { count: minutes });
  }
  const hours = Math.round(minutes / 60);
  return hours < 48 ? t("schedules.time.inHours", { count: hours }) : t("schedules.time.inDays", { count: Math.round(hours / 24) });
}

/** Next run for display: "in 3 h · Thu, 17.12., 03:00". */
export function nextRunText(iso: string | null, now: number): string {
  if (iso === null) {
    return t("schedules.time.none");
  }
  return `${untilText(iso, now)} · ${formatDateTime(iso, { weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" })}`;
}
