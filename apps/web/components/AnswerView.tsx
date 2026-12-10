'use client';

import { useMemo, useState } from 'react';
import type { AnswerPayload, Citation } from '@marginalia/shared';
import { Pill } from './ui';

interface Props {
  payload: AnswerPayload;
  onOpenCitation: (citation: Citation) => void;
}

/** Splits the answer into blocks: a markdown table row becomes a table, prose keeps its chips. */
function renderWithChips(text: string, citations: Citation[], onOpen: (c: Citation) => void) {
  const chip = (part: string, index: number) => {
    const match = part.match(/^\[(\d{1,2})\]$/);
    if (!match) return <span key={index}>{part}</span>;
    const marker = Number(match[1]);
    const citation = citations.find((c) => c.marker === marker);
    if (!citation) {
      return (
        <span key={index} className="mx-0.5 text-ink-300" title="This marker names a passage that was not used">
          [{marker}]
        </span>
      );
    }
    const weak = citation.support === 'weak';
    return (
      <button
        key={index}
        onClick={() => onOpen(citation)}
        title={`${citation.documentTitle} · v${citation.versionNo} · p.${citation.page}`}
        className={`mx-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded px-1 align-[0.1em] font-mono text-[10px] font-medium transition ${
          weak
            ? 'bg-amber-pale text-amber-ink ring-1 ring-amber/50 hover:bg-amber/25'
            : 'bg-ink-900 text-paper hover:bg-ink-700'
        }`}
      >
        {marker}
      </button>
    );
  };

  // A quoted table row is a table row, not a sentence full of pipes: the answer
  // comes from the document, and the document had columns.
  // The citation marker sits after the row ("| a | b | [1]"), so peel trailing
  // markers off before deciding what a line is.
  const rowBody = (line: string) => line.replace(/(\s*\[\d{1,2}\])+\s*$/, '').trim();
  const isRow = (line: string) => /^\|.*\|$/.test(rowBody(line));
  const cells = (line: string) =>
    rowBody(line)
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
  const isRule = (line: string) => cells(line).every((cell) => /^:?-{2,}:?$/.test(cell));

  return text.split(/\n{2,}/).map((block, blockIndex) => {
    const lines = block.split('\n').filter((line) => line.trim().length > 0);
    const rows = lines.filter(isRow);
    if (rows.length > 0 && rows.length === lines.length) {
      const body = rows.filter((row) => !isRule(row));
      return (
        <table key={blockIndex} className="mb-3 w-full border-collapse text-left text-sm last:mb-0">
          <tbody>
            {body.map((row, rowIndex) => (
              <tr key={rowIndex} className="border-b border-ink-200/60 last:border-0">
                {cells(row).map((cell, cellIndex) => (
                  <td key={cellIndex} className="py-1.5 pr-4 align-top text-ink-800">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    return (
      <p key={blockIndex} className="mb-3 last:mb-0">
        {block.split(/(\[\d{1,2}\])/g).map((part, index) => chip(part, index))}
      </p>
    );
  });
}

export function AnswerView({ payload, onOpenCitation }: Props) {
  const [showSources, setShowSources] = useState(false);
  const uniqueCitations = useMemo(() => {
    const seen = new Set<string>();
    return payload.citations.filter((c) => {
      if (seen.has(c.chunkId)) return false;
      seen.add(c.chunkId);
      return true;
    });
  }, [payload.citations]);

  if (payload.refused) {
    const reason =
      payload.refusalReason === 'no-passages'
        ? 'Nothing in your library was close enough to this question.'
        : payload.refusalReason === 'model-declined'
          ? 'The passages do not contain an answer to this.'
          : payload.refusalReason === 'no-citations'
            ? 'An answer came back that could not be tied to any passage, so it was withheld.'
            : 'Too little of the answer could be traced back to your documents, so it was withheld.';
    return (
      <div className="animate-fade-up">
        <div className="rounded-lg border border-amber/40 bg-amber-pale px-4 py-3">
          <div className="flex items-center gap-2">
            <Pill tone="warn">No answer</Pill>
            <span className="text-sm text-ink-700">{payload.answer}</span>
          </div>
          <p className="mt-1.5 text-xs leading-relaxed text-ink-500">{reason}</p>
        </div>

        {payload.refusalReason === 'ungrounded' && payload.answer ? (
          <details className="mt-3 text-xs text-ink-500">
            <summary className="cursor-pointer select-none">Show the withheld answer and why</summary>
            <p className="mt-2 rounded-lg bg-white/60 p-3 leading-relaxed text-ink-600">{payload.answer}</p>
            <ul className="mt-2 space-y-1">
              {payload.grounding.sentences.map((sentence, index) => (
                <li key={index} className="flex gap-2">
                  <span className={`mt-0.5 font-mono text-[10px] ${sentence.supported ? 'text-sage' : 'text-ember'}`}>
                    {sentence.score.toFixed(2)}
                  </span>
                  <span>{sentence.text}</span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}

        {payload.sources.length ? (
          <div className="mt-4">
            <button
              onClick={() => setShowSources((v) => !v)}
              className="text-[11px] font-medium uppercase tracking-[0.08em] text-ink-400 transition hover:text-ink-700"
            >
              {showSources ? 'Hide' : 'Show'} the {payload.sources.length} passages it read
            </button>
            {showSources ? (
              <ul className="mt-2 space-y-2">
                {payload.sources.map((source) => (
                  <li key={source.chunkId} className="rounded-lg border border-ink-900/10 bg-white/50 p-3">
                    <div className="mb-1 font-mono text-[10px] uppercase tracking-wide text-ink-400">
                      {source.documentTitle} · v{source.versionNo} · p.{source.page}
                      {source.pageTo !== source.page ? `-${source.pageTo}` : ''} · {source.kind}
                    </div>
                    <p className="text-xs leading-relaxed text-ink-500">{source.preview}...</p>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="animate-fade-up">
      <div className="text-[15px] leading-[1.7] text-ink-800">
        {renderWithChips(payload.answer, payload.citations, onOpenCitation)}
      </div>

      {uniqueCitations.length ? (
        <div className="mt-4 space-y-2">
          {uniqueCitations.map((citation) => (
            <button
              key={citation.chunkId}
              onClick={() => onOpenCitation(citation)}
              className="group block w-full rounded-lg border border-ink-900/10 bg-white/60 p-3 text-left transition hover:border-ink-900/25 hover:bg-white"
            >
              <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-wide text-ink-400">
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded bg-ink-900 px-1 text-[9px] text-paper">
                  {citation.marker}
                </span>
                <span className="truncate">{citation.documentTitle}</span>
                <span className="text-ink-300">v{citation.versionNo}</span>
                <span className="text-ink-300">
                  p.{citation.page}
                  {citation.pageTo !== citation.page ? `-${citation.pageTo}` : ''}
                </span>
                {citation.support === 'weak' ? (
                  <span
                    className="text-amber-ink"
                    title="This passage only partly supports the sentence it is attached to"
                  >
                    weak support
                  </span>
                ) : null}
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-ink-600 group-hover:text-ink-800">
                &ldquo;{citation.quote}&rdquo;
              </p>
            </button>
          ))}
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-400">
        <span>
          {payload.grounding.totalSentences > 0
            ? `${payload.grounding.supportedSentences}/${payload.grounding.totalSentences} sentences traceable to a passage`
            : 'Single-sentence answer'}
        </span>
        <span className="text-ink-200">·</span>
        <span>
          {payload.latencyMs} ms · {payload.provider === 'extractive' ? 'extractive reader' : payload.model}
        </span>
        {payload.grounding.verdict === 'thin' ? (
          <>
            <span className="text-ink-200">·</span>
            <span className="text-amber-ink">part of this answer is not traceable</span>
          </>
        ) : null}
      </div>
    </div>
  );
}
