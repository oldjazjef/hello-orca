import { z } from "zod";
import { DisplayName, Email, Password } from "./auth.js";

/** Response of `GET /api/setup/status` (public). */
export const SetupStatus = z.object({ setupRequired: z.boolean(), setupTokenRequired: z.boolean() });
export type SetupStatus = z.infer<typeof SetupStatus>;

const requiredName = (label: string) =>
  z
    .string()
    .trim()
    .min(1, { error: `Please enter ${label}.` })
    .max(100, { error: "At most 100 characters allowed." });

/** Public address of the instance: http(s) URL, stored without a trailing slash. */
export const PublicUrl = z
  .string()
  .trim()
  .pipe(z.url({ protocol: /^https?$/, error: "Please enter an address with http:// or https://." }))
  .transform((value) => value.replace(/\/+$/, ""));

/** Setup code (`ORCA_SETUP_TOKEN` of the server). */
export const SetupToken = z.string().trim().max(200, { error: "At most 200 characters allowed." });

/** Step 1 of the setup wizard. */
export const SetupInstanceStep = z.object({ instanceName: requiredName("an instance name"), setupToken: SetupToken.optional() });
/** Step 2: admin account. */
export const SetupAdminStep = z.object({ adminEmail: Email, adminDisplayName: DisplayName, password: Password });
/** Step 3: confirm the address. */
export const SetupAddressStep = z.object({ publicUrl: PublicUrl });
/** Step 4: first workspace. */
export const SetupWorkspaceStep = z.object({ workspaceName: requiredName("a workspace name") });

/** Body of `POST /api/setup`: all steps of the wizard together. */
export const SetupRequest = z.object({
  ...SetupInstanceStep.shape,
  ...SetupAdminStep.shape,
  ...SetupAddressStep.shape,
  ...SetupWorkspaceStep.shape,
  /** Only needed if the server has `ORCA_SETUP_TOKEN` set. */
  setupToken: SetupToken.optional(),
});
export type SetupRequest = z.infer<typeof SetupRequest>;
/** Input shape (before normalization), e.g. for forms. */
export type SetupRequestInput = z.input<typeof SetupRequest>;
