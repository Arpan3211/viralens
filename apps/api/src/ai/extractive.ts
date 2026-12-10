import type { PromptSource } from './prompts.ts';
import { scanForInjection } from '../ingest/scanner.ts';

const STOP = new Set(
  `the a an and or of to in for on at by is are was were be been being with as it its this that these those from
   what which who whom how why when where do does did can could should would will shall may might must i you we they
   he she not no if then than there their our your more most other some any tell me give please under over into about`
    .split(/\s+/)
    .filter(Boolean),
);

/** Crude suffix stripping. Enough to match "governs" to "governed"; not a stemmer. */
export function stem(word: string): string {
  if (word.length <= 4) return word;
  for (const suffix of ['ing', 'edly', 'ed', 'es', 'ly', 's']) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 4) return word.slice(0, -suffix.length);
  }
  return word;
}

export function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9'.-]*/g) ?? []).filter((w) => w.length > 1 && !STOP.has(w));
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** How much of the claim's vocabulary a passage contains, length-normalised. */
export function overlapScore(sentence: string, questionWords: Set<string>): number {
  const words = contentWords(sentence);
  if (!words.length) return 0;
  let hit = 0;
  for (const word of words) if (questionWords.has(word)) hit++;
  return hit / Math.sqrt(words.length);
}

/** Plain best-match sentence. Used to pick the quote a citation shows. */
export function bestSentence(text: string, questionWords: Set<string>): { sentence: string; score: number } {
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])|(?<=\|)\n|\n{2,}/).map((s) => s.trim()).filter(Boolean);
  const candidates = sentences.length ? sentences : [text];
  let best = { sentence: candidates[0] ?? text.slice(0, 400), score: -1 };
  for (const sentence of candidates) {
    const score = overlapScore(sentence, questionWords);
    if (score > best.score) best = { sentence, score };
  }
  return best;
}

export interface RankedSentence {
  marker: number;
  sentence: string;
  score: number;
  /** Fraction of the question's distinct terms this sentence contains. */
  coverage: number;
  flagged: boolean;
}

/**
 * Offline reader: ranks every sentence in the retrieved passages by how much of
 * the question's rare vocabulary it contains.
 *
 * Weighting by inverse document frequency is what makes this usable. A plain
 * overlap count rewards long sentences full of common words, so "what is the
 * late payment interest rate?" matched a paragraph about price indexation.
 * Weighting rare terms means "interest" and "rate" decide it instead.
 */
export function rankSentences(question: string, sources: PromptSource[]): RankedSentence[] {
  const rows: Array<{ marker: number; sentence: string; words: string[]; flagged: boolean }> = [];
  for (const source of sources) {
    for (const sentence of source.content.split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])|(?<=\|)\n|\n{2,}/)) {
      const trimmed = sentence.trim();
      if (trimmed.length < 15) continue;
      rows.push({
        marker: source.marker,
        sentence: trimmed,
        words: [...new Set(contentWords(trimmed))],
        flagged: scanForInjection(trimmed).length > 0,
      });
    }
  }
  if (!rows.length) return [];

  const df = new Map<string, number>();
  for (const row of rows) for (const word of row.words) df.set(word, (df.get(word) ?? 0) + 1);
  const total = rows.length;
  const idf = (word: string) => Math.log((total + 1) / ((df.get(word) ?? 0) + 0.5));

  const queryTerms = [...new Set(contentWords(question))];
  const queryStems = new Set(queryTerms.map(stem));

  return rows
    .map((row) => {
      const present = new Set(row.words);
      const presentStems = new Set(row.words.map(stem));
      let idfScore = 0;
      for (const term of queryTerms) if (present.has(term)) idfScore += idf(term);

      // Rarity-weighted: "much" and "required" say little about whether a
      // passage answers the question; "recovery" and "objective" say a lot.
      let coveredWeight = 0;
      let totalWeight = 0;
      for (const term of queryStems) {
        const weight = idf(term) + 0.1;
        totalWeight += weight;
        if (presentStems.has(term)) coveredWeight += weight;
      }
      const coverage = totalWeight ? coveredWeight / totalWeight : 0;

      const lengthPenalty = Math.sqrt(Math.max(4, row.words.length));
      const normalised = idfScore / lengthPenalty;
      // A heading shares the question's vocabulary without answering it:
      // "4.2 Late payment" covers the question and says nothing. Short or
      // numbered fragments lose to a real sentence covering it as well.
      // Table rows are legitimately short, so they are exempt.
      const trimmed = row.sentence.trim();
      const looksLikeHeading =
        /^(\d+\.)+\d*\s/.test(trimmed) ||
        (row.words.length < 7 && !trimmed.includes('|') && !/\d/.test(trimmed));
      const headingPenalty = looksLikeHeading ? 0.45 : 1;
      return {
        marker: row.marker,
        sentence: row.sentence,
        coverage,
        // Coverage of the question's own vocabulary decides, with the IDF score
        // breaking ties between sentences that cover it equally well.
        score: (coverage * 0.75 + normalised * 0.25) * headingPenalty,
        flagged: row.flagged,
      };
    })
    .map((row) => ({ ...row, score: row.flagged ? row.score * 0.05 : row.score }))
    .sort((a, b) => b.score - a.score);
}

/**
 * No model key configured. Rather than a canned demo answer, this reads the
 * passages the way a person would: rank the sentences against the question and
 * quote the best two verbatim, with their markers. Everything it emits is
 * document text, so the citation and grounding checks downstream run for real.
 */
export function extractiveAnswer(question: string, sources: PromptSource[]): string[] {
  if (!sources.length) return ['NOT_IN_LIBRARY'];
  const ranked = rankSentences(question, sources);
  const best = ranked[0];
  if (!best || best.score <= 0) return ['NOT_IN_LIBRARY'];
  // The reader has no idea whether a passage *answers* a question, only whether
  // it is about the same words. Without a floor it happily quotes an unrelated
  // sentence for a question the library cannot answer, which is the one thing
  // this product must never do.
  //
  // The floor comes from the golden set rather than from taste: the three
  // unanswerable questions top out at 0.23 coverage of the question's terms,
  // and the weakest answerable question that has a real answer in its passage
  // sits at 0.32. 0.30 sits between them. Refusing is the safe failure here: a
  // wrong quote is worse than "I couldn't find that in your documents."
  if (best.coverage < 0.3) return ['NOT_IN_LIBRARY'];

  const picked: RankedSentence[] = [];
  for (const candidate of ranked) {
    if (candidate.score < best.score * 0.55) break;
    if (picked.some((p) => p.sentence === candidate.sentence || p.marker === candidate.marker)) continue;
    picked.push(candidate);
    if (picked.length === 2) break;
  }
  return [
    picked
      .map((p) => `${p.sentence.replace(/\s+/g, ' ').trim()} [${p.marker}]`)
      .join(' '),
  ];
}
