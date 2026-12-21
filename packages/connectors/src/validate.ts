import type { ConnectorManifest, ConnectorSettingValue, ConnectorSettingValues } from "@orca/protocol";

/** Result of checking the settings of a source against its connector's manifest. */
export type SettingsCheck = { readonly ok: true; readonly settings: ConnectorSettingValues } | { readonly ok: false; readonly errors: string[] };

/**
 * Checks values against the manifest: unknown keys are rejected, the type of each value must match its field, required fields
 * (secret or not) must be present. `secretKeys` are the secret settings that already have a value. Secret fields never appear in
 * the returned `settings`; `secrets` are checked only for presence by key.
 */
export function checkSettings(manifest: ConnectorManifest, values: ConnectorSettingValues, secretKeys: ReadonlySet<string>): SettingsCheck {
  const errors: string[] = [];
  const settings: Record<string, ConnectorSettingValue> = {};
  const fields = new Map(manifest.settings.map((field) => [field.key, field]));
  for (const key of Object.keys(values)) {
    const field = fields.get(key);
    if (field === undefined) {
      errors.push(`Unknown setting "${key}".`);
    } else if (field.secret) {
      errors.push(`"${field.label}" is a secret; send it with the secrets.`);
    }
  }
  for (const field of manifest.settings) {
    if (field.secret) {
      if (field.required && !secretKeys.has(field.key)) {
        errors.push(`"${field.label}" is required.`);
      }
      continue;
    }
    const raw = values[field.key] ?? field.default;
    if (raw === undefined || (typeof raw === "string" && raw.trim() === "")) {
      if (field.required) {
        errors.push(`"${field.label}" is required.`);
      }
      continue;
    }
    const problem = problemWith(field.kind, raw, field.options?.map((option) => option.value));
    if (problem === undefined) {
      settings[field.key] = typeof raw === "string" ? raw.trim() : raw;
    } else {
      errors.push(`"${field.label}" ${problem}`);
    }
  }
  return errors.length === 0 ? { ok: true, settings } : { ok: false, errors };
}

function problemWith(kind: string, value: ConnectorSettingValue, options: readonly string[] | undefined): string | undefined {
  switch (kind) {
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? undefined : "must be a number.";
    case "boolean":
      return typeof value === "boolean" ? undefined : "must be true or false.";
    case "select":
      return typeof value === "string" && (options === undefined || options.includes(value)) ? undefined : "must be one of the offered values.";
    case "url":
      return typeof value === "string" && (URL.canParse(value) || URL.canParse(`https://${value}`) || /^[\w.-]+@[\w.-]+:/.test(value)) ? undefined : "must be a web address.";
    case "path":
      return typeof value === "string" && /^(?:\/|[A-Za-z]:[\\/])/.test(value) ? undefined : "must be an absolute path.";
    default:
      return typeof value === "string" ? undefined : "must be text.";
  }
}
