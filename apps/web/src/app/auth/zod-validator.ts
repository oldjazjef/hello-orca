import type { AbstractControl, ValidationErrors, ValidatorFn } from "@angular/forms";
import type { z } from "zod";
import { t } from "../i18n/i18n";

/** English text of the "invalid input" fallback; also what a form-level check stores for a password mismatch. */
const INVALID_INPUT = "Invalid input.";
/** Stored by the forms themselves (not by the protocol); shown in the active language. */
export const PASSWORDS_MISMATCH = "The passwords do not match.";
export const SETUP_TOKEN_REQUIRED = "Please enter the setup code.";

type Localizer = readonly [pattern: RegExp, text: (match: RegExpExecArray) => string];

/**
 * The validation messages of `@orca/protocol` are English only. Each one is mapped to a message key here, so forms can
 * show it in the active language; a message nobody mapped is shown as it is.
 */
const LOCALIZERS: readonly Localizer[] = [
  [/^Invalid input\.$/, () => t("auth.validation.invalid")],
  [/^The passwords do not match\.$/, () => t("auth.validation.passwordsMatch")],
  [/^Please enter the setup code\.$/, () => t("auth.validation.setupTokenRequired")],
  [/^Please enter a valid email address\.$/, () => t("auth.validation.email")],
  [/^Please enter a name\.$/, () => t("auth.validation.nameRequired")],
  [/^The name may be at most 100 characters long\.$/, () => t("auth.validation.nameTooLong")],
  [/^The password must be at least (\d+) characters long\.$/, (m) => t("auth.validation.passwordMin", { min: m[1] ?? "" })],
  [/^The password may be at most (\d+) characters long\.$/, (m) => t("auth.validation.passwordMax", { max: m[1] ?? "" })],
  [/^Please enter a password\.$/, () => t("auth.validation.passwordRequired")],
  [/^Please enter the current password\.$/, () => t("auth.validation.currentPasswordRequired")],
  [/^Please enter an instance name\.$/, () => t("auth.validation.instanceNameRequired")],
  [/^Please enter a workspace name\.$/, () => t("auth.validation.workspaceNameRequired")],
  [/^Please enter a project name\.$/, () => t("auth.validation.projectNameRequired")],
  [/^Please enter a team name\.$/, () => t("auth.validation.teamNameRequired")],
  [/^Please enter an agent name\.$/, () => t("auth.validation.agentNameRequired")],
  [/^At most (\d+) characters allowed\.$/, (m) => t("auth.validation.maxChars", { max: m[1] ?? "" })],
  [/^Please enter an address with http:\/\/ or https:\/\/\.$/, () => t("auth.validation.publicUrl")],
  [/^Lowercase letters, digits and hyphens only, at most 32 characters/, () => t("auth.validation.handle")],
  [/^Lowercase letters, digits and hyphens only, at most 63 characters/, () => t("auth.validation.alias")],
  [/^Lowercase letters, digits, dot, underscore and hyphen only/, () => t("auth.validation.capability")],
  [/^An approved command is empty\.$/, () => t("auth.validation.commandEmpty")],
  [/^Only letters, digits and the characters space /, () => t("auth.validation.commandChars")],
  [/^At most (\d+) characters per command allowed\.$/, (m) => t("auth.validation.commandMax", { max: m[1] ?? "" })],
  [/^At most (\d+) commands allowed\.$/, (m) => t("auth.validation.commandsMax", { max: m[1] ?? "" })],
  [/^The model name is empty\.$/, () => t("auth.validation.modelEmpty")],
  [/^Only letters, digits and the characters \. _ : /, () => t("auth.validation.modelChars")],
  [/^The handle "(.*)" is used more than once\.$/, (m) => t("auth.validation.handleDuplicate", { handle: m[1] ?? "" })],
  [/^The mode ".*" is not yet available for Codex agents\.$/, () => t("auth.validation.codexEditAndRun")],
  [/^Please enter an https:\/\/ or ssh address/, () => t("auth.validation.gitUrl")],
  [/^Not a valid address \(e\.g\. https:\/\/openrouter/, () => t("auth.validation.providerUrl")],
  [/^Only http:\/\/ and https:\/\/ addresses are allowed\.$/, () => t("auth.validation.providerUrlScheme")],
  [/^Put the key into the API key field/, () => t("auth.validation.providerUrlUser")],
  [/^The address must not contain \? or #\.$/, () => t("auth.validation.providerUrlQuery")],
  [/^A compatible endpoint needs its address\.$/, () => t("auth.validation.providerUrlRequired")],
  [/^The official API needs a key\.$/, () => t("auth.validation.providerKeyRequired")],
  [/^The key must not contain spaces or special characters\.$/, () => t("auth.validation.providerKeyChars")],
  [/^A model provider with this name already exists/, () => t("auth.validation.providerDuplicate")],
  [
    /^The model provider "(.*)" runs with (.*); the agent needs the capability "(.*)"\.$/,
    (m) => t("auth.validation.providerCliMismatch", { name: m[1] ?? "", cli: m[2] ?? "", capability: m[3] ?? "" }),
  ],
  [/^Agents use this provider with their CLI/, () => t("auth.validation.providerKindLocked")],
  [/^Invalid branch name\.$/, () => t("auth.validation.branchName")],
  [/^Please type the project name\.$/, () => t("auth.validation.projectNameConfirm")],
];

/** A validation message (English, as the protocol or a form produces it) in the active language. */
export function localizeMessage(message: string): string {
  for (const [pattern, text] of LOCALIZERS) {
    const match = pattern.exec(message);
    if (match !== null) {
      return text(match);
    }
  }
  return message;
}

/** Reactive-Forms validator that applies a Zod schema (from `@orca/protocol`) to the control's value. */
export function zodValidator(schema: z.ZodType): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const result = schema.safeParse(control.value);
    if (result.success) {
      return null;
    }
    // The raw (English) message is stored; `visibleError` translates it when it is shown.
    return { zod: result.error.issues[0]?.message ?? INVALID_INPUT };
  };
}

/** A control's error message once it was touched, in the active language; otherwise `null`. */
export function visibleError(control: AbstractControl): string | null {
  const errors = control.errors;
  if (errors === null || !(control.touched || control.dirty)) {
    return null;
  }
  const message: unknown = errors["zod"] ?? errors["message"];
  return localizeMessage(typeof message === "string" ? message : INVALID_INPUT);
}
