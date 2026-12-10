/**
 * The wire contract between apps/api and apps/web.
 *
 * These types are the single source of truth for what the API returns. The web
 * app imports them directly (no codegen, no hand-copied duplicates), so a change
 * to a response shape is a compile error in the component that renders it.
 */

export type VersionStatus = 'queued' | 'processing' | 'ready' | 'failed';

export interface User {
  id: string;
  email: string;
  createdAt: string;
}

export interface DocumentVersionSummary {
  id: string;
  versionNo: number;
  filename: string;
  pageCount: number | null;
  chunkCount: number;
  byteSize: number;
  status: VersionStatus;
  error: string | null;
  createdAt: string;
  supersededAt: string | null;
}

export interface DocumentSummary {
  id: string;
  title: string;
  /** Version number that answers are currently drawn from. */
  currentVersion: number;
  status: VersionStatus;
  pageCount: number | null;
  chunkCount: number;
  byteSize: number;
  createdAt: string;
  updatedAt: string;
  /** Passages in this document that look like instructions aimed at an AI. */
  injectionFlags: string[];
  error: string | null;
}

export interface DocumentDetail extends DocumentSummary {
  versions: DocumentVersionSummary[];
}

export interface PageText {
  page: number;
  text: string;
}

export interface Citation {
  /** The [n] marker as it appears in the answer text. */
  marker: number;
  chunkId: string;
  documentId: string;
  versionId: string;
  documentTitle: string;
  versionNo: number;
  page: number;
  pageTo: number;
  /** Verbatim sentence lifted from the document, never written by the model. */
  quote: string;
  /** How well the cited sentence supports the claim it is attached to. */
  support: 'strong' | 'weak';
  supportScore: number;
}

export interface GroundingSentence {
  text: string;
  /** Best support score found across every retrieved passage. */
  score: number;
  supported: boolean;
}

export interface Grounding {
  supportedSentences: number;
  totalSentences: number;
  ratio: number;
  sentences: GroundingSentence[];
  /** 'ok' | 'thin' when much of the answer is not traceable to a passage. */
  verdict: 'ok' | 'thin';
}

export interface SourcePassage {
  marker: number;
  chunkId: string;
  documentId: string;
  versionId: string;
  documentTitle: string;
  versionNo: number;
  page: number;
  pageTo: number;
  kind: 'text' | 'table';
  score: number;
  preview: string;
}

export type RefusalReason = 'model-declined' | 'no-citations' | 'ungrounded' | 'no-passages';

export interface AnswerPayload {
  id: string;
  question: string;
  answer: string;
  refused: boolean;
  refusalReason: RefusalReason | null;
  citations: Citation[];
  sources: SourcePassage[];
  grounding: Grounding;
  latencyMs: number;
  provider: string;
  model: string;
}

export interface ApiError {
  error: { code: string; message: string; details?: unknown };
}

/** SSE event names used by POST /api/chat. */
export type ChatStreamEvent =
  | { event: 'status'; data: { stage: 'searching' | 'reading' | 'writing'; detail: string } }
  | { event: 'token'; data: { text: string } }
  | { event: 'done'; data: AnswerPayload }
  | { event: 'error'; data: { message: string; code: string } };
