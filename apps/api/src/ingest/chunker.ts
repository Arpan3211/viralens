import type { Block } from './blocks.ts';

export interface ChunkDraft {
  pageFrom: number;
  pageTo: number;
  section: string | null;
  kind: 'text' | 'table';
  content: string;
  tokenEstimate: number;
}

export interface ChunkOptions {
  targetTokens: number;
  overlapTokens: number;
}

/** Deliberately crude and deliberately stable: ~3.9 characters per token. */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 3.9));
}

interface Piece {
  block: Block;
  text: string;
  tokens: number;
  pageFrom: number;
  pageTo: number;
  section: string | null;
  kind: 'text' | 'table';
}

function toPiece(block: Block): Piece {
  return {
    block,
    text: block.text,
    tokens: estimateTokens(block.text),
    pageFrom: block.page,
    pageTo: block.kind === 'heading' ? block.page : block.pageTo,
    section: block.section || null,
    kind: block.kind === 'table' ? 'table' : 'text',
  };
}

/**
 * Tables are split by rows with the header repeated, never mid-row: a row
 * without its header is worse than a row that is missing entirely.
 */
function splitTable(piece: Piece, maxTokens: number): Piece[] {
  if (piece.kind !== 'table' || piece.tokens <= maxTokens) return [piece];
  const rows = (piece.block as Extract<Block, { kind: 'table' }>).rows;
  if (rows.length < 3) return [piece];
  const header = rows[0];
  const body = rows.slice(1);
  const headerTokens = estimateTokens(header.join(' | '));
  const budget = Math.max(headerTokens + 20, maxTokens - headerTokens);
  const out: Piece[] = [];
  let current: string[][] = [];
  let tokens = headerTokens;
  const flush = () => {
    if (!current.length) return;
    const chunkRows = [header, ...current];
    const text = chunkRows
      .map((r) => `| ${r.join(' | ')} |`)
      .join('\n');
    out.push({ ...piece, text: `${text}`, tokens: estimateTokens(text) });
    current = [];
    tokens = headerTokens;
  };
  for (const row of body) {
    const rowTokens = estimateTokens(row.join(' | '));
    if (tokens + rowTokens > budget) flush();
    current.push(row);
    tokens += rowTokens;
  }
  flush();
  return out;
}

export function chunkBlocks(blocks: Block[], options: ChunkOptions): ChunkDraft[] {
  const target = Math.max(200, options.targetTokens);
  const overlap = Math.max(0, Math.min(options.overlapTokens, Math.floor(target / 3)));
  const pieces = blocks.flatMap((b) => splitTable(toPiece(b), Math.floor(target * 2.5)));

  const chunks: ChunkDraft[] = [];
  let buffer: Piece[] = [];
  let bufferTokens = 0;

  const flush = () => {
    const content = buffer.map((p) => p.text).join('\n\n').trim();
    if (content) {
      const first = buffer[0];
      const last = buffer[buffer.length - 1];
      chunks.push({
        pageFrom: Math.min(...buffer.map((p) => p.pageFrom)),
        pageTo: Math.max(...buffer.map((p) => p.pageTo)),
        section: first?.section ?? null,
        kind: buffer.every((p) => p.kind === 'table') ? 'table' : 'text',
        content,
        tokenEstimate: estimateTokens(content),
      });
      void last;
    }
    // Carry the tail forward so a fact split across the boundary is in both.
    if (overlap > 0) {
      const carried: Piece[] = [];
      let carriedTokens = 0;
      for (let i = buffer.length - 1; i >= 0 && carriedTokens < overlap; i--) {
        const piece = buffer[i];
        if (!piece || piece.tokens > overlap) break;
        carried.unshift(piece);
        carriedTokens += piece.tokens;
      }
      buffer = carried;
      bufferTokens = carriedTokens;
    } else {
      buffer = [];
      bufferTokens = 0;
    }
  };

  for (const piece of pieces) {
    const isHeading = piece.block.kind === 'heading';
    if (isHeading) {
      // A heading belongs with the section it introduces, so it only forces a
      // break once the current chunk has real body text in it.
      const hasBody = buffer.some((p) => p.block.kind !== 'heading');
      if (hasBody && bufferTokens >= Math.floor(target * 0.6)) flush();
      buffer.push(piece);
      bufferTokens += piece.tokens;
      continue;
    }
    if (bufferTokens > 0 && bufferTokens + piece.tokens > target) flush();
    buffer.push(piece);
    bufferTokens += piece.tokens;
    if (bufferTokens >= target) flush();
  }
  flush();
  return chunks.filter((c) => c.content.length > 0);
}

/** Prefix used for the embedding only; quotes are matched against `content`. */
export function embedInput(title: string, section: string | null, content: string): string {
  const parts = [title];
  if (section) parts.push(section);
  return `${parts.join(' · ')}\n${content}`;
}
