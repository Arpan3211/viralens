/**
 * PDF -> layout.
 *
 * A PDF has no notion of a paragraph, a heading or a table. It has glyphs at
 * coordinates. Everything downstream (chunking, citations, "page 4") depends on
 * turning those glyphs into lines and cells that are faithful to what a reader
 * sees, so this file does that and nothing else.
 *
 * The two things that matter for this product:
 *  - tables must survive as rows and columns, because a value's meaning depends
 *    on its row and column header, and a chunk that loses them is a chunk that
 *    produces confidently wrong answers;
 *  - the text stays verbatim, because quotes in answers are matched against it.
 */

export interface Cell {
  text: string;
  x0: number;
  x1: number;
}

export interface Line {
  y: number;
  size: number;
  bold: boolean;
  cells: Cell[];
}

export interface Page {
  number: number;
  width: number;
  height: number;
  lines: Line[];
}

interface RawItem {
  str: string;
  width: number;
  height: number;
  transform: number[];
  fontName: string;
  hasEOL?: boolean;
}

const CJK = /[\u3000-\u9fff\uff00-\uffef]/;

function joinRun(parts: Array<{ str: string; gap: number; size: number }>): string {
  let out = '';
  for (const part of parts) {
    if (!out) {
      out = part.str;
      continue;
    }
    const needsSpace = part.gap > part.size * 0.12 && !CJK.test(out.slice(-1)) && !CJK.test(part.str[0] ?? '');
    out += needsSpace ? ` ${part.str}` : part.str;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function buildLines(items: RawItem[]): Line[] {
  const usable = items.filter((i) => i.str.trim().length > 0);
  if (!usable.length) return [];

  const enriched = usable.map((item) => {
    const size = Math.hypot(item.transform[2] ?? 0, item.transform[3] ?? 0) || item.height || 10;
    return {
      str: item.str,
      x0: item.transform[4] ?? 0,
      x1: (item.transform[4] ?? 0) + (item.width || 0),
      y: item.transform[5] ?? 0,
      size,
      fontName: item.fontName ?? '',
    };
  });

  enriched.sort((a, b) => (Math.abs(a.y - b.y) > 2 ? b.y - a.y : a.x0 - b.x0));

  const lines: Array<{ y: number; size: number; fontName: string; items: typeof enriched }> = [];
  for (const item of enriched) {
    const current = lines[lines.length - 1];
    const tolerance = current ? Math.max(1.5, Math.min(item.size, current.size) * 0.35) : 0;
    if (current && Math.abs(item.y - current.y) <= tolerance) {
      current.items.push(item);
      current.size = Math.max(current.size, item.size);
    } else {
      lines.push({ y: item.y, size: item.size, fontName: item.fontName, items: [item] });
    }
  }

  return lines.map((line) => {
    const sorted = [...line.items].sort((a, b) => a.x0 - b.x0);
    const bold = sorted.some((i) => /bold|black|heavy|semib/i.test(i.fontName));
    const gapThreshold = Math.max(5, line.size * 0.9);
    const cells: Cell[] = [];
    let run: Array<{ str: string; gap: number; size: number }> = [];
    let runStart = sorted[0].x0;
    let prevX1 = sorted[0].x0;

    for (const item of sorted) {
      const gap = item.x0 - prevX1;
      if (run.length > 0 && gap > gapThreshold) {
        cells.push({ text: joinRun(run), x0: runStart, x1: prevX1 });
        run = [];
        runStart = item.x0;
      }
      run.push({ str: item.str, gap: run.length === 0 ? 0 : gap, size: item.size });
      prevX1 = item.x1;
    }
    if (run.length) cells.push({ text: joinRun(run), x0: runStart, x1: prevX1 });

    return {
      y: line.y,
      size: line.size,
      bold,
      cells: cells.filter((c) => c.text.length > 0),
    };
  });
}

function medianSize(lines: Line[]): number {
  const sizes = lines.map((l) => l.size).sort((a, b) => a - b);
  if (!sizes.length) return 10;
  return sizes[Math.floor(sizes.length / 2)] ?? 10;
}

/**
 * Two-column pages look exactly like a two-column table to a naive detector:
 * every line has two cells. Left prose also has long cells. Both signals
 * together separate "this page is laid out in columns" from "this page contains
 * a table", which is the false positive that ruins table extraction.
 */
function looksMultiColumn(page: Page): boolean {
  const lines = page.lines.filter((l) => l.cells.length > 0);
  if (lines.length < 8) return false;
  const twoCell = lines.filter((l) => l.cells.length === 2);
  if (twoCell.length / lines.length < 0.6) return false;
  const avgFirstCell = twoCell.reduce((sum, l) => sum + (l.cells[0]?.text.length ?? 0), 0) / twoCell.length;
  return avgFirstCell > 40;
}

function readMultiColumn(page: Page): Line[] {
  const mid = page.width / 2;
  const left: Line[] = [];
  const right: Line[] = [];
  for (const line of page.lines) {
    const first = line.cells[0];
    if (!first) continue;
    const single = { ...line, cells: [{ ...first, text: joinRun(line.cells.map((c) => ({ str: c.text, gap: c.x1 - c.x0, size: line.size }))) }] };
    if (first.x0 < mid - 5) left.push(single);
    else right.push(single);
  }
  return [...left, ...right];
}

/**
 * Running headers and footers are repeated furniture. Left in, they become the
 * most "central" text on every page and pollute retrieval and quotes.
 */
function stripFurniture(pages: Page[]): Page[] {
  if (pages.length < 3) return pages;
  const key = (s: string) => s.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  const counts = new Map<string, number>();
  for (const page of pages) {
    const edge = [page.lines[0], page.lines[page.lines.length - 1]].filter(Boolean);
    for (const line of edge) {
      const text = line.cells.map((c) => c.text).join(' ');
      if (!text || text.length > 120) continue;
      const k = key(text);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  const threshold = Math.max(3, Math.ceil(pages.length * 0.5));
  const furniture = new Set([...counts.entries()].filter(([, n]) => n >= threshold).map(([k]) => k));
  const pageNumberish = /^(page\s*)?\d+(\s*(of|\/)\s*\d+)?$/i;

  return pages.map((page) => {
    const lines = page.lines.filter((line, index) => {
      const isEdge = index === 0 || index === page.lines.length - 1;
      if (!isEdge) return true;
      const text = line.cells.map((c) => c.text).join(' ');
      if (pageNumberish.test(text.trim())) return false;
      return !furniture.has(key(text));
    });
    return { ...page, lines };
  });
}

export async function readPdfLayout(bytes: Buffer): Promise<{ pages: Page[]; pageCount: number }> {
  // Loaded lazily: the legacy build pulls in a lot of code and the API should
  // start fast. Cast through unknown because pdfjs ships its own d.ts shape.
  const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs' as string)) as unknown as {
    getDocument: (opts: Record<string, unknown>) => { promise: Promise<unknown> };
  };

  const doc = (await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    isEvalSupported: false,
    useWorkerFetch: false,
    disableFontFace: true,
  }).promise) as {
    numPages: number;
    getPage: (n: number) => Promise<{
      getViewport: (o: { scale: number }) => { width: number; height: number };
      getTextContent: () => Promise<{ items: RawItem[] }>;
    }>;
  };

  const pages: Page[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const lines = buildLines(content.items);

    let ordered = lines;
    const draft: Page = { number: n, width: viewport.width, height: viewport.height, lines };
    if (looksMultiColumn(draft)) ordered = readMultiColumn(draft);

    pages.push({ ...draft, lines: ordered });
  }

  return { pages: stripFurniture(pages), pageCount: doc.numPages };
}

export function pagePlainText(page: Page): string {
  return page.lines.map((line) => line.cells.map((c) => c.text).join('  ')).join('\n');
}

export { medianSize };
