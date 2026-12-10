import type {
  AnswerPayload,
  DocumentDetail,
  DocumentSummary,
  PageText,
  User,
} from '@marginalia/shared';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: init.body instanceof FormData ? init.headers : { 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  const text = await res.text();
  const body = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'error', err?.message ?? 'Something went wrong.', err?.details);
  }
  return body as T;
}

export const api = {
  me: () => request<{ user: User }>('/api/auth/me'),
  signup: (email: string, password: string) =>
    request<{ user: User }>('/api/auth/signup', { method: 'POST', body: JSON.stringify({ email, password }) }),
  login: (email: string, password: string) =>
    request<{ user: User }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }),
  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
  deleteAccount: () => request<{ ok: true }>('/api/auth/account', { method: 'DELETE' }),

  documents: () => request<{ documents: DocumentSummary[] }>('/api/documents'),
  document: (id: string) => request<{ document: DocumentDetail }>(`/api/documents/${id}`),
  chunks: (id: string) =>
    request<{ chunks: Array<{ id: string; page: number; pageTo: number; kind: string; section: string | null; tokens: number; flags: string[]; content: string }> }>(
      `/api/documents/${id}/chunks`,
    ),
  pages: (id: string, versionId: string, from: number, to: number) =>
    request<{ pages: PageText[] }>(`/api/documents/${id}/versions/${versionId}/pages?from=${from}&to=${to}`),
  deleteDocument: (id: string) => request<{ ok: true }>(`/api/documents/${id}`, { method: 'DELETE' }),

  upload: async (file: File, mode?: 'replace' | 'keep') => {
    const form = new FormData();
    form.append('file', file);
    if (mode) form.append('mode', mode);
    return request<{ document: DocumentDetail }>('/api/documents', { method: 'POST', body: form });
  },
};

export type ChatEvent =
  | { type: 'status'; stage: 'searching' | 'reading' | 'writing'; detail: string }
  | { type: 'token'; text: string }
  | { type: 'done'; payload: AnswerPayload }
  | { type: 'error'; message: string };

/**
 * The answer arrives as server-sent events over a POST, so this reads the body
 * stream itself rather than using EventSource (which cannot send a body).
 */
export async function streamChat(
  body: { question: string; documentIds?: string[]; history: Array<{ role: 'user' | 'assistant'; content: string }> },
  onEvent: (event: ChatEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`${API_URL}/api/chat`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    let message = 'The answer could not be started.';
    try {
      message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
    } catch {
      /* keep the default */
    }
    onEvent({ type: 'error', message });
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let split = buffer.indexOf('\n\n');
    while (split !== -1) {
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      let event = 'message';
      let data = '';
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (data) {
        try {
          const parsed = JSON.parse(data) as Record<string, unknown>;
          if (event === 'status') {
            onEvent({ type: 'status', stage: parsed.stage as 'searching', detail: String(parsed.detail) });
          } else if (event === 'token') {
            onEvent({ type: 'token', text: String(parsed.text) });
          } else if (event === 'done') {
            onEvent({ type: 'done', payload: parsed as unknown as AnswerPayload });
          } else if (event === 'error') {
            onEvent({ type: 'error', message: String(parsed.message ?? 'Something went wrong.') });
          }
        } catch {
          /* ignore a malformed frame */
        }
      }
      split = buffer.indexOf('\n\n');
    }
  }
}
