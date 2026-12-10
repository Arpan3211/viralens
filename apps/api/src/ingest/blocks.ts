import type { Line, Page } from './pdf.ts';

export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string; page: number; section: string }
  | { kind: 'paragraph'; text: string; page: number; pageTo: number; section: string }
  | { kind: 'table'; rows: string[][]; text: string; page: number; pageTo: number; section: string };

const SENTENCE_END = /[.!?:;]["')\]]?$/;

function median(values: number[]): number {
  if (!values.length) return 10;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 10;
}

/** Markdown is the densest format an LLM reads reliably; keep row structure. */
export function tableToMarkdown(rows: string[][]): string {
  if (!rows.length) return '';
  const width = Math.max(...rows.map((r) => r.length));
  const normalise = (row: string[]) =>
    Array.from({ length: width }, (_, i) => (row[i] ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim());
  const [head, ...body] = rows;
  const lines = [`| ${normalise(head).join(' | ')} |`, `| ${Array.from({ length: width }, () => '---').join(' | ')} |`];
  for (const row of body) lines.push(`| ${normalise(row).join(' | ')} |`);
  return lines.join('\n');
}

interface TableRun {
  rows: string[][];
  startIndex: number;
  endIndex: number;
}

/**
 * A table run is a stretch of consecutive lines that all have two or more
 * cells and roughly the same number of them. Two rows minimum: a single
 * multi-cell line is usually a heading and a value on one baseline, not a table.
 */
function findTableRuns(lines: Line[]): TableRun[] {
  const runs: TableRun[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line || line.cells.length < 2) {
      i++;
      continue;
    }
    const columns = line.cells.length;
    const rows: string[][] = [line.cells.map((c) => c.text)];
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j];
      if (!next || next.cells.length < 2) break;
      if (Math.abs(next.cells.length - columns) > 1) break;
      rows.push(next.cells.map((c) => c.text));
      j++;
    }
    if (rows.length >= 2) {
      runs.push({ rows, startIndex: i, endIndex: j - 1 });
      i = j;
    } else {
      i++;
    }
  }
  return runs;
}

function isHeading(line: Line, baseSize: number, next: Line | undefined): boolean {
  if (line.cells.length !== 1) return false;
  const text = line.cells[0]?.text ?? '';
  if (!text || text.length > 110) return false;
  const bigger = line.size >= baseSize * 1.12;
  const boldShort = line.bold && text.length <= 90 && !SENTENCE_END.test(text);
  const numbered = /^(\d+(\.\d+)*|[IVX]+\.|[A-Z]\.)\s+\S/.test(text) && text.length <= 90 && !SENTENCE_END.test(text);
  if (!bigger && !boldShort && !numbered) return false;
  // A heading is followed by something, and is not itself a sentence.
  if (next && Math.abs(next.y - line.y) < line.size * 0.6) return false;
  return true;
}

function headingLevel(line: Line, baseSize: number): 1 | 2 | 3 {
  const ratio = line.size / baseSize;
  if (ratio >= 1.45) return 1;
  if (ratio >= 1.2) return 2;
  return 3;
}

export function buildBlocks(pages: Page[]): Block[] {
  const blocks: Block[] = [];
  const allSizes = pages.flatMap((p) => p.lines.map((l) => l.size));
  const baseSize = median(allSizes);

  const headings: Array<{ level: 1 | 2 | 3; text: string }> = [];
  const sectionPath = (): string => headings.slice(-2).map((h) => h.text).join(' > ');

  let open: { lines: string[]; page: number; pageTo: number; section: string; lastY: number; lastSize: number } | null =
    null;

  const flushParagraph = () => {
    if (!open) return;
    const text = open.lines.join(' ').replace(/\s+/g, ' ').trim();
    if (text.length > 0) {
      blocks.push({ kind: 'paragraph', text, page: open.page, pageTo: open.pageTo, section: open.section });
    }
    open = null;
  };

  for (let p = 0; p < pages.length; p++) {
    const page = pages[p];
    const runs = findTableRuns(page.lines);
    const tableByStart = new Map(runs.map((r) => [r.startIndex, r]));
    const inTable = new Set<number>();
    for (const run of runs) for (let k = run.startIndex; k <= run.endIndex; k++) inTable.add(k);

    for (let i = 0; i < page.lines.length; i++) {
      const line = page.lines[i];
      if (!line) continue;
      const run = tableByStart.get(i);
      if (run) {
        flushParagraph();
        const rows = run.rows.filter((r) => r.some((c) => c.trim().length > 0));
        if (rows.length >= 2) {
          blocks.push({
            kind: 'table',
            rows,
            text: tableToMarkdown(rows),
            page: page.number,
            pageTo: page.number,
            section: sectionPath(),
          });
        }
        continue;
      }
      if (inTable.has(i)) continue;

      const text = line.cells.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim();
      if (!text) continue;

      if (isHeading(line, baseSize, page.lines[i + 1])) {
        flushParagraph();
        const level = headingLevel(line, baseSize);
        headings.length = Math.min(headings.length, level - 1);
        headings.push({ level, text });
        blocks.push({ kind: 'heading', level, text, page: page.number, section: sectionPath() });
        continue;
      }

      if (open) {
        const gap = open.lastY - line.y;
        const sameBlockGap = gap < Math.max(open.lastSize, line.size) * 1.9;
        const pageBreakContinues =
          page.number !== open.pageTo &&
          !SENTENCE_END.test(open.lines[open.lines.length - 1] ?? '') &&
          /^[a-z(]/.test(text);
        if (!sameBlockGap && !pageBreakContinues) flushParagraph();
      }

      if (!open) {
        open = { lines: [], page: page.number, pageTo: page.number, section: sectionPath(), lastY: line.y, lastSize: line.size };
      }
      // De-hyphenate words split across lines, the way a reader would.
      const previous = open.lines[open.lines.length - 1];
      if (previous && /[a-z]-$/.test(previous) && /^[a-z]/.test(text)) {
        open.lines[open.lines.length - 1] = previous.slice(0, -1) + text;
      } else {
        open.lines.push(text);
      }
      open.pageTo = page.number;
      open.lastY = line.y;
      open.lastSize = line.size;
    }
  }
  flushParagraph();
  return blocks;
}
