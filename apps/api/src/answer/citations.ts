import type { Citation, Grounding, GroundingSentence } from '@marginalia/shared';
import { bestSentence, contentWords } from '../ai/extractive.ts';
import type { PromptSource } from '../ai/prompts.ts';

export const REFUSAL_SENTINEL = 'NOT_IN_LIBRARY';

const STRONG_SUPPORT = 0.6;
const SUPPORTED_SENTENCE = 0.5;

function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9'.-]*/g) ?? []).filter((w) => w.length > 1);
}

/**
 * How much of the claim's vocabulary the passage contains, 0..1.
 *
 * Numbers get extra weight on purpose. "The fee is 25%" and "the fee is 10%"
 * share almost every word, and a passage that is missing the number is exactly
 * the failure mode this product exists to prevent, so a missing numeric token
 * caps the score below the strong threshold.
 */
export function supportScore(claim: string, passage: string): number {
  const claimWords = [...new Set(contentWords(claim))];
  if (!claimWords.length) return 0;
  const passageWords = new Set(words(passage));
  let hits = 0;
  for (const word of claimWords) if (passageWords.has(word)) hits++;
  let score = hits / claimWords.length;
  const numbers = claimWords.filter((w) => /^\d/.test(w));
  if (numbers.some((n) => !passageWords.has(n))) score *= 0.6;
  return Math.round(score * 1000) / 1000;
}

export interface AnswerSentence {
  text: string;
  markers: number[];
}

/**
 * Splits the answer into sentences and pulls the [n] markers out of each one.
 * The marker's position inside the sentence is what makes attribution possible:
 * the sentence it trails is the claim it is supposed to support.
 */
export function parseAnswer(text: string): AnswerSentence[] {
  const cleaned = text.replace(/\r/g, '');
  const rough = cleaned.split(/(?<=[.!?])\s+(?=\S)/);
  const out: AnswerSentence[] = [];
  let pending: number[] = [];

  for (const part of rough) {
    // A marker written at the end of a sentence lands at the start of the next
    // chunk after splitting, so it is pulled back onto the sentence it cites.
    const leadingMatch = part.match(/^(?:\s*\[\d{1,2}\])+/);
    const leading = leadingMatch ? [...leadingMatch[0].matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1])) : [];
    if (leading.length) {
      const previous = out[out.length - 1];
      if (previous) previous.markers = [...new Set([...previous.markers, ...leading])];
      else pending.push(...leading);
    }
    const body = leadingMatch ? part.slice(leadingMatch[0].length) : part;
    const inline = [...body.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1]));
    // Strip markers with their leading whitespace, otherwise "90 days [1]."
    // becomes "90 days ." and the quote never matches the document.
    const sentence = body.replace(/\s*\[\d{1,2}\]/g, '').replace(/\s+/g, ' ').trim();
    if (sentence.length === 0) {
      if (inline.length) {
        const previous = out[out.length - 1];
        if (previous) previous.markers = [...new Set([...previous.markers, ...inline])];
        else pending.push(...inline);
      }
      continue;
    }
    out.push({ text: sentence, markers: [...new Set([...pending, ...inline])] });
    pending = [];
  }
  return out;
}

export function isRefusal(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.toUpperCase().startsWith(REFUSAL_SENTINEL)) return true;
  return /^(i (could not|couldn't|cannot|can't) find (that|this|an answer))/i.test(trimmed);
}

/**
 * Turns markers into citations, and refuses to invent a quote.
 *
 * The model never writes the quote: for each claim we look inside the passage it
 * named and lift the sentence that best matches the claim. A quote in the UI is
 * therefore always a verbatim sentence from the user's own document, and a
 * marker pointing at a passage that does not support its claim shows up as
 * `weak` instead of silently looking authoritative.
 */
export function attributeCitations(answerText: string, sources: PromptSource[]): Citation[] {
  const byMarker = new Map(sources.map((s) => [s.marker, s]));
  const out = new Map<string, Citation>();

  for (const sentence of parseAnswer(answerText)) {
    if (!sentence.markers.length) continue;
    const claimWords = new Set(contentWords(sentence.text));
    for (const marker of sentence.markers) {
      const source = byMarker.get(marker);
      if (!source) continue;
      const { sentence: quote } = bestSentence(source.content, claimWords);
      const score = supportScore(sentence.text, quote);
      const candidate: Citation = {
        marker,
        chunkId: source.chunkId ?? String(marker),
        documentId: source.documentId ?? '',
        versionId: source.versionId ?? '',
        documentTitle: source.title,
        versionNo: source.versionNo,
        page: source.page,
        pageTo: source.pageTo,
        quote: quote.replace(/\s+/g, ' ').trim().slice(0, 600),
        support: score >= STRONG_SUPPORT ? 'strong' : 'weak',
        supportScore: score,
      };
      const key = `${marker}:${candidate.chunkId}`;
      const existing = out.get(key);
      if (!existing || candidate.supportScore > existing.supportScore) out.set(key, candidate);
    }
  }
  return [...out.values()].sort((a, b) => a.marker - b.marker);
}

/**
 * Sentence-level check of the whole answer, not just the cited parts: a model
 * can add a fluent closing sentence that no passage supports, and that sentence
 * is exactly the one a reader would act on.
 */
export function groundingReport(answerText: string, sources: PromptSource[]): Grounding {
  const sentences = parseAnswer(answerText).filter((s) => s.text.length >= 25 && contentWords(s.text).length >= 3);
  const results: GroundingSentence[] = sentences.map((sentence) => {
    const claimWords = new Set(contentWords(sentence.text));
    let best = 0;
    for (const source of sources) {
      const { sentence: passageSentence } = bestSentence(source.content, claimWords);
      const score = supportScore(sentence.text, passageSentence);
      if (score > best) best = score;
    }
    return { text: sentence.text.slice(0, 400), score: best, supported: best >= SUPPORTED_SENTENCE };
  });
  const supported = results.filter((r) => r.supported).length;
  const ratio = results.length ? supported / results.length : 0;
  return {
    supportedSentences: supported,
    totalSentences: results.length,
    ratio: Math.round(ratio * 100) / 100,
    sentences: results,
    verdict: results.length > 0 && ratio < 0.6 ? 'thin' : 'ok',
  };
}
