import type { KnowledgeKind } from "@orca/protocol";

// Proactive knowledge (stage 2): which approved rules and decisions are related to a request. Plain word matching, no
// language model: the words of the request are compared with title (weight 3), tags (2) and text (1) of each candidate.
// Pure and deterministic, so it can be tested and explained.

/** Words that carry no topic (English and German). */
const STOP_WORDS: ReadonlySet<string> = new Set(
  (
    "a an and are as at be but by can could do does for from had has have how i if in into is it its just like make me my new not of on or our out please " +
    "should so than that the their them then there these they this to up us use want was we what when which who will with would you your add also any all " +
    "und der die das den dem des ein eine einen einem einer eines ist sind war wird werden wurde nicht auch aber oder mit für von zu zum zur auf aus bei nach " +
    "wie was wer wo wir ihr sie ich mir mich uns noch nur schon mal bitte kann könnte soll sollte muss müssen haben hat hatte dass wenn dann dies diese dieser"
  ).split(" "),
);

/** A candidate scores at least this much (e.g. a word in the title and one in the text) … */
export const MATCH_MIN_SCORE = 4;
/** … and matches at least this many different words of the request. */
export const MATCH_MIN_WORDS = 2;

/** The words of a text that carry a topic: lower case, without diacritics-insensitive stop words, lightly stemmed. */
export function topicWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/`[^`]*`/g, " ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word) && !/^\d+$/.test(word))
    .map(stem);
  return [...new Set(words)];
}

/** Cuts common English and German plural and verb endings, so that "lists" matches "list" and "Listen" matches "Liste". */
export function stem(word: string): string {
  let result = word;
  for (const suffix of ["ungen", "ern", "en", "es", "er", "ed", "s"]) {
    if (result.length - suffix.length >= 4 && result.endsWith(suffix)) {
      result = result.slice(0, -suffix.length);
      break;
    }
  }
  return result.length >= 6 && result.endsWith("e") ? result.slice(0, -1) : result;
}

/** An entry that may match. */
export interface MatchCandidate {
  readonly id: string;
  readonly kind: KnowledgeKind;
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
}

export interface KnowledgeMatch {
  readonly id: string;
  readonly score: number;
  /** The words of the request that matched. */
  readonly words: readonly string[];
}

/**
 * The candidates that fit a request, best first: at least `MATCH_MIN_WORDS` different words match and the score reaches
 * `MATCH_MIN_SCORE`. Ties keep the order of the IDs, so the same input gives the same output. `limit` caps the result;
 * `excluded` leaves entries out (suppressed or already shown).
 */
export function matchKnowledge(request: string, candidates: readonly MatchCandidate[], limit: number, excluded: ReadonlySet<string> = new Set()): KnowledgeMatch[] {
  const wanted = topicWords(request);
  if (wanted.length === 0 || limit <= 0) {
    return [];
  }
  const matches: KnowledgeMatch[] = [];
  for (const candidate of candidates) {
    if (excluded.has(candidate.id)) {
      continue;
    }
    const title = new Set(topicWords(candidate.title));
    const tags = new Set(candidate.tags.flatMap((tag) => topicWords(tag)));
    const body = new Set(topicWords(candidate.body));
    let score = 0;
    const words: string[] = [];
    for (const word of wanted) {
      const weight = title.has(word) ? 3 : tags.has(word) ? 2 : body.has(word) ? 1 : 0;
      if (weight > 0) {
        score += weight;
        words.push(word);
      }
    }
    if (words.length >= MATCH_MIN_WORDS && score >= MATCH_MIN_SCORE) {
      matches.push({ id: candidate.id, score, words });
    }
  }
  return matches.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, limit);
}

/** The first sentence of a Markdown text as plain text, at most `max` characters. */
export function firstSentence(text: string, max = 160): string {
  const plain = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[#>*_`|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const end = plain.search(/[.!?](\s|$)/);
  const sentence = end === -1 ? plain : plain.slice(0, end + 1);
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence;
}

/** Ranks entries of other bases for a new project by the overlap of title and tags with its name and description. */
export function rankForStarter(projectText: string, candidates: readonly MatchCandidate[]): { id: string; score: number }[] {
  const wanted = new Set(topicWords(projectText));
  return candidates
    .map((candidate) => {
      const title = new Set(topicWords(candidate.title));
      const tags = new Set(candidate.tags.flatMap((tag) => topicWords(tag)));
      let score = 0;
      for (const word of wanted) {
        score += title.has(word) ? 2 : tags.has(word) ? 3 : 0;
      }
      return { id: candidate.id, score };
    })
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
}

/** A rule that may go into a job briefing. */
export interface BriefingCandidate extends Omit<MatchCandidate, "kind"> {
  /** Rules of the instance base hold everywhere and go in first. */
  readonly global: boolean;
  /** When it was last confirmed or edited (ISO time). */
  readonly confirmedAt: string;
}

/**
 * The rules of a job briefing, best first: the global ones (at most half of the places), then those that share words with the instruction (title
 * weighs 3, tags 2, text 1), then the most recently confirmed. No threshold: free places are always filled.
 */
export function rankBriefingRules<T extends BriefingCandidate>(instruction: string, candidates: readonly T[], limit: number): T[] {
  const wanted = topicWords(instruction);
  const scored = candidates.map((candidate) => {
    const title = new Set(topicWords(candidate.title));
    const tags = new Set(candidate.tags.flatMap((tag) => topicWords(tag)));
    const body = new Set(topicWords(candidate.body));
    const score = wanted.reduce((sum, word) => sum + (title.has(word) ? 3 : tags.has(word) ? 2 : body.has(word) ? 1 : 0), 0);
    return { candidate, score };
  });
  const byRelevance = (a: (typeof scored)[number], b: (typeof scored)[number]): number =>
    b.score - a.score ||
    Date.parse(b.candidate.confirmedAt) - Date.parse(a.candidate.confirmedAt) ||
    (a.candidate.id < b.candidate.id ? -1 : a.candidate.id > b.candidate.id ? 1 : 0);
  // Global rules go first, but take at most half of the places, so rules that fit the task always get room.
  const globalFirst = scored.filter((item) => item.candidate.global).sort(byRelevance).slice(0, Math.floor(limit / 2));
  const chosen = new Set(globalFirst.map((item) => item.candidate.id));
  const rest = scored.filter((item) => !chosen.has(item.candidate.id)).sort(byRelevance);
  return [...globalFirst, ...rest].slice(0, limit).map((item) => item.candidate);
}
