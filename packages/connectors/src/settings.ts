import { z } from "zod";
import type { ConnectorContext } from "./types.js";
import { ConnectorError } from "./types.js";

/** Settings and secrets of a run as one flat record of strings, numbers and booleans. */
export function mergedSettings(ctx: Pick<ConnectorContext, "settings" | "secrets">): Record<string, string | number | boolean> {
  return { ...ctx.settings, ...ctx.secrets };
}

/** Parses the merged settings with the connector's schema; a missing or wrong field becomes a message the user can act on. */
export function parseSettings<S extends z.ZodType>(ctx: Pick<ConnectorContext, "settings" | "secrets">, schema: S, labels: Readonly<Record<string, string>>): z.output<S> {
  const parsed = schema.safeParse(mergedSettings(ctx));
  if (parsed.success) {
    return parsed.data;
  }
  const problems = parsed.error.issues.map((issue) => {
    const key = String(issue.path[0] ?? "");
    const label = labels[key] ?? key;
    return issue.code === "invalid_type" && issue.input === undefined ? `"${label}" is missing.` : `"${label}": ${issue.message}`;
  });
  throw new ConnectorError(`Please check the settings. ${[...new Set(problems)].join(" ")}`);
}

/** A list from a text field: one entry per line or separated by commas; empty entries and duplicates are dropped. */
export function listOf(value: string | undefined): string[] {
  if (value === undefined) {
    return [];
  }
  return [...new Set(value.split(/[\n,]+/).map((entry) => entry.trim()).filter((entry) => entry !== ""))];
}

/** Number of documents to take: the run's limit. */
export function takeLimit(ctx: Pick<ConnectorContext, "limit">): number {
  return Math.max(1, ctx.limit);
}

/** The text field as a string setting (empty = not set). */
export const OptionalText = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value.trim() === "" ? undefined : value.trim()));
