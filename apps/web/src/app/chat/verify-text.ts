import type { JobVerify } from "@orca/protocol";
import { t } from "../i18n/i18n";

/** Result of a job's verify loop for humans; `undefined` if nothing was checked. */
export function verifyText(verify: JobVerify | null): string | undefined {
  if (verify === null) {
    return undefined;
  }
  const command = verify.command ?? "–";
  if (!verify.ok) {
    return t("chat.thread.checksRed", { rounds: verify.repairRounds, command });
  }
  return verify.repairRounds === 0 ? t("chat.thread.checksGreen", { command }) : t("chat.thread.checksGreenRounds", { rounds: verify.repairRounds, command });
}
