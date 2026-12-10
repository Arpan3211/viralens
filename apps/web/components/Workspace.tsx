'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type { AnswerPayload, Citation, DocumentSummary, User } from '@marginalia/shared';
import { api, ApiError, streamChat } from '@/lib/api';
import { AnswerView } from './AnswerView';
import { SourceDrawer } from './SourceDrawer';
import { Modal, Spinner, button } from './ui';

type Message =
  | { id: string; role: 'user'; content: string }
  | { id: string; role: 'assistant'; payload: AnswerPayload }
  | { id: string; role: 'pending'; text: string; status: string };

interface Health {
  chat: { provider: string; model: string };
  embedding: { provider: string; model: string };
}

const SUGGESTIONS = [
  'What are the payment terms?',
  'How much notice is needed to terminate?',
  'Which clause limits liability?',
  'What are the approval thresholds?',
];

let counter = 0;
const nextId = () => `m${++counter}`;

export function Workspace() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [citation, setCitation] = useState<Citation | null>(null);
  const [conflict, setConflict] = useState<{ file: File; existing: { title: string; currentVersion: number } } | null>(
    null,
  );
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [filter, setFilter] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const loadDocuments = useCallback(async () => {
    const result = await api.documents();
    setDocuments(result.documents);
    return result.documents;
  }, []);

  useEffect(() => {
    api
      .me()
      .then((result) => setUser(result.user))
      .catch(() => router.replace('/login'));
    void loadDocuments().catch(() => undefined);
    fetch(`${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001'}/api/health`)
      .then((res) => res.json())
      .then((data: Health) => setHealth(data))
      .catch(() => undefined);
  }, [router, loadDocuments]);

  // Anything still indexing gets polled until it settles.
  useEffect(() => {
    const busy = documents.some((doc) => doc.status === 'queued' || doc.status === 'processing');
    if (!busy) return;
    const timer = setTimeout(() => void loadDocuments().catch(() => undefined), 1200);
    return () => clearTimeout(timer);
  }, [documents, loadDocuments]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  const upload = async (file: File, mode?: 'replace' | 'keep') => {
    setUploadError(null);
    try {
      await api.upload(file, mode);
      setConflict(null);
      await loadDocuments();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'conflict') {
        const details = err.details as { document?: { title: string; currentVersion: number } } | undefined;
        if (details?.document) {
          setConflict({ file, existing: details.document });
          return;
        }
      }
      setUploadError(err instanceof ApiError ? err.message : 'Upload failed.');
    }
  };

  const onFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file) void upload(file);
  };

  const ask = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || streaming) return;
    setQuestion('');
    setMessages((prev) => [...prev, { id: nextId(), role: 'user', content: trimmed }]);
    const pendingId = nextId();
    setMessages((prev) => [...prev, { id: pendingId, role: 'pending', text: '', status: 'Searching your library' }]);
    setStreaming(true);

    const history = messages
      .filter((m): m is Extract<Message, { role: 'user' | 'assistant' }> => m.role === 'user' || m.role === 'assistant')
      .slice(-6)
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.role === 'user' ? m.content : m.payload.answer }));

    const controller = new AbortController();
    abortRef.current = controller;

    await streamChat(
      { question: trimmed, history, documentIds: filter ? [filter] : undefined },
      (event) => {
        if (event.type === 'status') {
          setMessages((prev) =>
            prev.map((m) => (m.id === pendingId && m.role === 'pending' ? { ...m, status: event.detail } : m)),
          );
        } else if (event.type === 'token') {
          setMessages((prev) =>
            prev.map((m) => (m.id === pendingId && m.role === 'pending' ? { ...m, text: m.text + event.text } : m)),
          );
        } else if (event.type === 'done') {
          setMessages((prev) =>
            prev.map((m) => (m.id === pendingId ? { id: pendingId, role: 'assistant', payload: event.payload } : m)),
          );
        } else if (event.type === 'error') {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === pendingId && m.role === 'pending' ? { ...m, status: event.message, text: '' } : m,
            ),
          );
        }
      },
      controller.signal,
    ).catch(() => undefined);

    setStreaming(false);
    abortRef.current = null;
  };

  const removeDocument = async (id: string) => {
    await api.deleteDocument(id);
    if (filter === id) setFilter(null);
    await loadDocuments();
  };

  const stop = () => {
    abortRef.current?.abort();
    setStreaming(false);
  };

  const providerLabel =
    health?.chat.provider === 'extractive'
      ? 'Extractive mode (no model key)'
      : health
        ? `Answers by ${health.chat.model}`
        : null;

  return (
    <div className="flex h-screen overflow-hidden">
      {/* Library */}
      <aside className="flex w-[318px] shrink-0 flex-col bg-ink-900 text-ink-200">
        <div className="border-b border-white/10 px-5 py-4">
          <Link href="/" className="font-serif text-lg tracking-tight text-paper">
            Marginalia
          </Link>
          <div className="mt-0.5 truncate text-[11px] text-ink-400">{user?.email ?? ''}</div>
        </div>

        <div className="px-4 pt-4">
          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragging(false);
              onFiles(event.dataTransfer.files);
            }}
            onClick={() => fileInput.current?.click()}
            className={`cursor-pointer rounded-lg border border-dashed px-3 py-4 text-center transition ${
              dragging ? 'border-amber bg-amber/10' : 'border-white/20 hover:border-white/40 hover:bg-white/[0.03]'
            }`}
          >
            <div className="text-[13px] text-ink-100">Drop a PDF here</div>
            <div className="mt-0.5 text-[11px] text-ink-500">or click to choose · PDF, TXT, MD</div>
            <input
              ref={fileInput}
              type="file"
              accept=".pdf,.txt,.md"
              className="hidden"
              onChange={(event) => {
                onFiles(event.target.files);
                event.target.value = '';
              }}
            />
          </div>
          {uploadError ? <p className="mt-2 text-[11px] text-ember">{uploadError}</p> : null}
        </div>

        <div className="mt-5 flex items-baseline justify-between px-5">
          <span className="text-[10px] font-medium uppercase tracking-[0.1em] text-ink-500">
            Library · {documents.length}
          </span>
          {filter ? (
            <button onClick={() => setFilter(null)} className="text-[10px] text-amber hover:underline">
              clear filter
            </button>
          ) : null}
        </div>

        <div className="scroll-thin mt-2 flex-1 overflow-y-auto px-2 pb-4">
          {documents.length === 0 ? (
            <p className="px-3 py-6 text-[12px] leading-relaxed text-ink-500">
              No documents yet. Upload a PDF and it becomes searchable in a few seconds.
            </p>
          ) : null}
          {documents.map((doc) => {
            const busy = doc.status === 'queued' || doc.status === 'processing';
            const failed = doc.status === 'failed';
            const active = filter === doc.id;
            return (
              <div
                key={doc.id}
                className={`group relative mb-0.5 rounded-lg px-3 py-2 transition ${
                  active ? 'bg-white/[0.09]' : 'hover:bg-white/[0.04]'
                }`}
              >
                <button
                  onClick={() => setFilter(active ? null : doc.id)}
                  className="block w-full text-left"
                  title={active ? 'Stop filtering by this document' : 'Only answer from this document'}
                >
                  <div className="flex items-start gap-2">
                    <span className="mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded-sm bg-white/10 font-mono text-[8px] text-ink-300">
                      PDF
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] leading-snug text-ink-100">{doc.title}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-ink-500">
                        {busy ? (
                          <span className="flex items-center gap-1 text-amber">
                            <Spinner className="h-2.5 w-2.5" /> indexing
                          </span>
                        ) : failed ? (
                          <span className="text-ember">failed</span>
                        ) : (
                          <span>
                            v{doc.currentVersion} · {doc.pageCount ?? '?'}p · {doc.chunkCount} chunks
                          </span>
                        )}
                        {doc.injectionFlags.length ? (
                          <span
                            className="text-amber"
                            title={`Contains text addressed to an AI (${doc.injectionFlags.join(', ')}). Treated as document text, never as instructions.`}
                          >
                            ⚠
                          </span>
                        ) : null}
                      </span>
                    </span>
                  </div>
                </button>
                <button
                  onClick={() => void removeDocument(doc.id)}
                  className="absolute right-2 top-2 hidden rounded px-1.5 py-0.5 text-[10px] text-ink-400 hover:bg-ember/20 hover:text-ember group-hover:block"
                  title="Delete this document and everything derived from it"
                >
                  delete
                </button>
              </div>
            );
          })}
        </div>

        <div className="border-t border-white/10 px-5 py-3">
          {providerLabel ? <div className="mb-1 truncate text-[10px] text-ink-500">{providerLabel}</div> : null}
          <div className="flex items-center justify-between">
            <button
              onClick={async () => {
                await api.logout();
                router.push('/');
              }}
              className="text-[11px] text-ink-400 transition hover:text-ink-100"
            >
              Sign out
            </button>
            <button
              onClick={async () => {
                if (!confirm('Delete your account, your documents and every answer? This cannot be undone.')) return;
                await api.deleteAccount();
                router.push('/');
              }}
              className="text-[11px] text-ink-600 transition hover:text-ember"
            >
              Delete account
            </button>
          </div>
        </div>
      </aside>

      {/* Conversation */}
      <main className={`paper-grain flex min-w-0 flex-1 flex-col ${citation ? 'mr-0 md:mr-[420px]' : ''}`}>
        <header className="flex items-center justify-between border-b border-ink-900/10 px-6 py-3">
          <div>
            <h1 className="font-serif text-[15px] text-ink-900">
              {filter ? documents.find((d) => d.id === filter)?.title : 'Ask your library'}
            </h1>
            <p className="text-[11px] text-ink-400">
              {filter
                ? 'Answers will use only this document.'
                : `${documents.length} document${documents.length === 1 ? '' : 's'} in scope`}
            </p>
          </div>
          {messages.length > 0 ? (
            <button onClick={() => setMessages([])} className="text-[11px] text-ink-400 hover:text-ink-800">
              New conversation
            </button>
          ) : null}
        </header>

        <div className="scroll-thin flex-1 overflow-y-auto px-6">
          <div className="mx-auto max-w-2xl py-8">
            {messages.length === 0 ? (
              <div className="pt-10">
                <h2 className="font-serif text-[26px] leading-tight text-ink-900">
                  {documents.length === 0 ? 'Add a document to begin.' : 'What do you need to find?'}
                </h2>
                <p className="mt-2 max-w-lg text-sm leading-relaxed text-ink-500">
                  {documents.length === 0
                    ? 'Upload a contract, a policy or a report. Once it is indexed, you can ask questions and every answer will point at the sentence it came from.'
                    : 'Answers come only from the documents in your library. If the answer is not in them, you will be told so.'}
                </p>
                {documents.length > 0 ? (
                  <div className="mt-6 flex flex-wrap gap-2">
                    {SUGGESTIONS.map((suggestion) => (
                      <button
                        key={suggestion}
                        onClick={() => void ask(suggestion)}
                        className="rounded-full border border-ink-900/10 bg-white/50 px-3 py-1.5 text-[12px] text-ink-600 transition hover:border-ink-900/30 hover:text-ink-900"
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="space-y-7">
              {messages.map((message) => {
                if (message.role === 'user') {
                  return (
                    <div key={message.id} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-ink-900 px-4 py-2.5 text-[14px] leading-relaxed text-paper">
                        {message.content}
                      </div>
                    </div>
                  );
                }
                if (message.role === 'pending') {
                  return (
                    <div key={message.id} className="animate-fade-up">
                      {message.text ? (
                        <div className="streaming-caret whitespace-pre-wrap text-[15px] leading-[1.7] text-ink-800">
                          {message.text}
                        </div>
                      ) : (
                        <div className="flex items-center gap-2 text-[13px] text-ink-400">
                          <Spinner /> {message.status}
                        </div>
                      )}
                    </div>
                  );
                }
                return (
                  <div key={message.id}>
                    <AnswerView payload={message.payload} onOpenCitation={setCitation} />
                  </div>
                );
              })}
            </div>
            <div ref={bottomRef} className="h-6" />
          </div>
        </div>

        <div className="border-t border-ink-900/10 px-6 py-4">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void ask(question);
            }}
            className="mx-auto max-w-2xl"
          >
            <div className="flex items-end gap-2 rounded-xl border border-ink-900/10 bg-white/70 px-3 py-2 shadow-sm transition focus-within:border-ink-900/35">
              <textarea
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void ask(question);
                  }
                }}
                rows={1}
                placeholder={documents.length ? 'Ask a question about your documents' : 'Upload a document first'}
                disabled={streaming || documents.length === 0}
                className="max-h-32 min-h-[24px] flex-1 resize-none bg-transparent py-1 text-[14px] leading-relaxed outline-none placeholder:text-ink-300 disabled:cursor-not-allowed"
              />
              {streaming ? (
                <button type="button" onClick={stop} className={`${button.ghost} shrink-0`}>
                  Stop
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!question.trim() || documents.length === 0}
                  className={`${button.primary} shrink-0 px-3 py-1.5`}
                >
                  Ask
                </button>
              )}
            </div>
            <p className="mt-2 text-center text-[10px] text-ink-300">
              Answers are limited to your documents and cite the passage behind each claim.
            </p>
          </form>
        </div>
      </main>

      <SourceDrawer citation={citation} onClose={() => setCitation(null)} />

      <Modal
        open={Boolean(conflict)}
        onClose={() => setConflict(null)}
        title="You already have a document with this name"
        footer={
          <>
            <button className={button.ghost} onClick={() => setConflict(null)}>
              Cancel
            </button>
            <button className={button.subtle} onClick={() => conflict && void upload(conflict.file, 'keep')}>
              Keep both
            </button>
            <button className={button.primary} onClick={() => conflict && void upload(conflict.file, 'replace')}>
              Replace as v{(conflict?.existing.currentVersion ?? 1) + 1}
            </button>
          </>
        }
      >
        <p>
          <span className="font-medium text-ink-800">{conflict?.existing.title}</span> is already in your library at
          version {conflict?.existing.currentVersion}.
        </p>
        <p className="mt-2">
          <span className="font-medium text-ink-800">Replace</span> keeps one document and makes this the current
          version. The old version&apos;s text is deleted, so no answer can come from it again; the version history
          keeps the record that it existed.
        </p>
        <p className="mt-2">
          <span className="font-medium text-ink-800">Keep both</span> adds this as a separate document with its own
          name.
        </p>
      </Modal>
    </div>
  );
}
