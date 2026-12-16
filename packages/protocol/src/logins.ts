import { z } from "zod";
import { IsoTimestamp } from "./workspaces.js";

// Sign-ins of the agent CLIs on a host (Claude, Codex, GitHub): see the status and sign in directly in hello-orca.
//
// The credentials themselves always stay on the host. Only the status (signed in, expiring,
// expired), the provider's sign-in link, a one-time device code (Codex, GitHub) and the confirmation code that
// Claude shows after signing in in the browser pass through the server. The latter is only passed on and never stored.

/** Providers a host can sign in to. `github` is not a capability but the login for push and PRs. */
export const LoginProvider = z.enum(["claude", "codex", "github"]);
export type LoginProvider = z.infer<typeof LoginProvider>;

/** Display name per provider. */
export const LOGIN_PROVIDER_LABELS: Readonly<Record<LoginProvider, string>> = {
  claude: "Claude",
  codex: "Codex",
  github: "GitHub",
};

/** The provider whose login a capability needs; `undefined` for capabilities without a login (e.g. `gpu`). */
export function loginProviderOfCapability(capability: string): LoginProvider | undefined {
  return capability === "claude" || capability === "codex" ? capability : undefined;
}

/**
 * Where the runner takes the login from: `orca` = signed in within hello-orca (the host's own login, independent of the terminal),
 * `host` = the CLI's login on the machine (picked up fresh before every job), `none` = none found.
 */
export const LoginSource = z.enum(["orca", "host", "none"]);
export type LoginSource = z.infer<typeof LoginSource>;

/**
 * State: `ok`; `expiring` (expires in the next few days); `expired` (expired or rejected by the provider: jobs
 * of this capability wait on this host until signed in again); `missing` (no login found).
 */
export const LoginState = z.enum(["ok", "expiring", "expired", "missing"]);
export type LoginState = z.infer<typeof LoginState>;

/** From this many days before expiry a login counts as `expiring`. */
export const LOGIN_EXPIRING_DAYS = 14;

/** Status of a provider on a host; never contains credentials. */
export const AgentLoginStatus = z.object({
  provider: LoginProvider,
  source: LoginSource,
  state: LoginState,
  /** Account, as far as known (email or GitHub username). */
  account: z.string().max(200).optional(),
  /** Expiry of the login, as far as known (Claude: hello-orca token, one year). */
  expiresAt: IsoTimestamp.optional(),
  /** Since when the login has been rejected (`expired`). */
  rejectedAt: IsoTimestamp.optional(),
  /** Short note for humans (English), e.g. the reason for the rejection. */
  detail: z.string().max(500).optional(),
});
export type AgentLoginStatus = z.infer<typeof AgentLoginStatus>;

/** State of a sign-in flow. */
export const LoginFlowState = z.enum(["starting", "waiting", "verifying", "succeeded", "failed", "cancelled"]);
export type LoginFlowState = z.infer<typeof LoginFlowState>;

/** A flow is finished when it has succeeded, failed or been cancelled. */
export function isFinishedLoginFlow(state: LoginFlowState): boolean {
  return state === "succeeded" || state === "failed" || state === "cancelled";
}

/** Maximum length of the confirmation code (after signing in Claude shows a long code with `#`). */
export const LOGIN_CODE_MAX_LENGTH = 1000;

/** Confirmation code the person pastes into hello-orca after signing in in the browser. */
export const LoginCode = z
  .string()
  .trim()
  .min(1, { error: "Please paste the code." })
  .max(LOGIN_CODE_MAX_LENGTH, { error: "The code is too long." })
  .regex(/^[\x21-\x7e]+$/, { error: "The code contains invalid characters." });

/** Only https links of the providers are shown as sign-in link. */
export const LoginUrl = z
  .url()
  .max(2000)
  .refine((value) => value.startsWith("https://"), { error: "Only https links." });

/** Fields of a flow that the host reports. */
export const LoginFlowFields = z.object({
  state: LoginFlowState,
  /** Provider page on which the person signs in. */
  url: LoginUrl.optional(),
  /** Device code the person enters on that page (Codex, GitHub). */
  userCode: z
    .string()
    .regex(/^[A-Za-z0-9-]{4,20}$/)
    .optional(),
  /** Must the person paste a code back into hello-orca after signing in (Claude)? */
  needsCode: z.boolean(),
  /** On `failed` the reason (English). */
  error: z.string().max(1000).optional(),
});
export type LoginFlowFields = z.infer<typeof LoginFlowFields>;

/** A sign-in flow as the web UI sees it. */
export const LoginFlow = LoginFlowFields.extend({
  id: z.uuid(),
  hostId: z.uuid(),
  provider: LoginProvider,
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type LoginFlow = z.infer<typeof LoginFlow>;

/** Body of `POST /api/workspaces/:id/hosts/:hostId/logins`. */
export const StartLoginRequest = z.object({ provider: LoginProvider });
export type StartLoginRequest = z.infer<typeof StartLoginRequest>;

/** Body of `POST /api/workspaces/:id/hosts/:hostId/logins/:flowId/code`. */
export const SubmitLoginCodeRequest = z.object({ code: LoginCode });
export type SubmitLoginCodeRequest = z.infer<typeof SubmitLoginCodeRequest>;
