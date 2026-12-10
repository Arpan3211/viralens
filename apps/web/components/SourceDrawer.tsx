'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { Citation, PageText } from '@marginalia/shared';
import { api } from '@/lib/api';
import { Spinner } from './ui';

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Finds the quote inside the page text. The chunker joins lines with spaces and
 * the PDF breaks words across lines, so the match has to tolerate any whitespace
 * between words rather than expect an exact substring.
 */
function highlight(text: string, quote: string): ReactNode {
  const words = quote.split(/\s+/).filter(Boolean).slice(0, 60);
  if (!words.length) return text;
  const pattern = new RegExp(words.map(escapeRegExp).join('\\s+'), 'i');
  const match = pattern.exec(text);
  if (!match) return text;
  return (
    <>
      {text.slice(0, match.index)}
      <mark className="quote">{match[0]}</mark>
      {text.slice(match.index + match[0].length)}
    </>
  );
}

export function SourceDrawer({ citation, onClose }: { citation: Citation | null; onClose: () => void }) {
  const [pages, setPages] = useState<PageText[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!citation) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPages([]);
    api
      .pages(citation.documentId, citation.versionId, citation.page, Math.min(citation.pageTo, citation.page + 1))
      .then((result) => {
        if (!cancelled) setPages(result.pages);
      })
      .catch((err: Error) => {
        if (!cancelled) setError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [citation]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!citation) return null;

  return (
    <aside className="fixed inset-y-0 right-0 z-40 flex w-full max-w-md flex-col border-l border-ink-900/10 bg-paper shadow-2xl animate-fade-up">
      <header className="flex items-start justify-between gap-4 border-b border-ink-900/10 px-5 py-4">
        <div className="min-w-0">
          <div className="truncate font-serif text-[15px] text-ink-900">{citation.documentTitle}</div>
          <div className="mt-1 font-mono text-[10px] uppercase tracking-wide text-ink-400">
            version {citation.versionNo} · page {citation.page}
            {citation.pageTo !== citation.page ? `-${citation.pageTo}` : ''} · marker [{citation.marker}]
          </div>
        </div>
        <button
          onClick={onClose}
          className="rounded-md px-2 py-1 text-sm text-ink-400 transition hover:bg-ink-900/5 hover:text-ink-800"
          aria-label="Close source"
        >
          Close
        </button>
      </header>

      <div className="border-b border-ink-900/10 bg-amber-pale px-5 py-3">
        <div className="text-[10px] font-medium uppercase tracking-[0.08em] text-amber-ink">Cited sentence</div>
        <p className="mt-1 text-[13px] leading-relaxed text-ink-700">{citation.quote}</p>
      </div>

      <div className="scroll-thin flex-1 overflow-y-auto px-5 py-4">
        {loading ? (
          <div className="flex items-center gap-2 text-xs text-ink-400">
            <Spinner /> Loading page {citation.page}
          </div>
        ) : error ? (
          <p className="text-xs text-ember">{error}</p>
        ) : (
          pages.map((page) => (
            <section key={page.page} className="mb-6">
              <div className="mb-2 font-mono text-[10px] uppercase tracking-wide text-ink-300">page {page.page}</div>
              <div className="whitespace-pre-wrap font-serif text-[12.5px] leading-[1.75] text-ink-600">
                {highlight(page.text, citation.quote)}
              </div>
            </section>
          ))
        )}
      </div>

      <footer className="border-t border-ink-900/10 px-5 py-3 text-[11px] leading-relaxed text-ink-400">
        This is the page as it was parsed from your upload. The highlighted run is matched against the document
        text, not written by a model.
      </footer>
    </aside>
  );
}
