// Lean resume: whether a predecessor's session is worth resuming. Resuming re-reads the whole conversation; while the
// provider's prompt cache is still warm that is cheap, afterwards a long conversation costs more than a fresh start.

const MINUTE_MS = 60_000;

/** How long after the end of a run its prompt cache counts as warm (with some margin below the providers' lifetimes). */
const CLAUDE_LOGIN_WARM_MS = 55 * MINUTE_MS;
const CLAUDE_PROVIDER_WARM_MS = 4 * MINUTE_MS;
const CODEX_WARM_MS = 25 * MINUTE_MS;

export interface ResumeFacts {
  /** Size of the predecessor's conversation; `null` = unknown. */
  readonly contextTokens: number | null;
  /** Largest conversation that is resumed with a cold cache; `null` = always resume. */
  readonly maxColdTokens: number | null;
  readonly finishedAt: Date | null;
  readonly now: Date;
  readonly capability: string;
  /** The predecessor ran on a model provider instead of the host's login. */
  readonly onProvider: boolean;
}

/** How long the prompt cache of a run stays warm. */
export function cacheWarmMs(capability: string, onProvider: boolean): number {
  if (capability === "codex") {
    return CODEX_WARM_MS;
  }
  return onProvider ? CLAUDE_PROVIDER_WARM_MS : CLAUDE_LOGIN_WARM_MS;
}

/** `true` if the conversation is small enough or its prompt cache is still warm. */
export function shouldResume(facts: ResumeFacts): boolean {
  if (facts.maxColdTokens === null || facts.contextTokens === null || facts.contextTokens <= facts.maxColdTokens) {
    return true;
  }
  return facts.finishedAt !== null && facts.now.getTime() - facts.finishedAt.getTime() < cacheWarmMs(facts.capability, facts.onProvider);
}
