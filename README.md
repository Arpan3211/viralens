# Marginalia

Chat with your own documents, with receipts.

Upload PDFs, ask questions in plain language, and get answers that quote the exact sentence they
came from, with the document, version and page. When the answer is not in your documents, it says so
instead of guessing.

Built as the ViralLens take-home exercise: a TypeScript retrieval-augmented app with a Next.js and
Tailwind frontend, an Express backend, and no ready-made "chat with your docs" product anywhere in
it.

---

## Run it

```bash
npm install
npm run setup     # writes .env, creates ./data, generates a session secret
npm run dev       # starts the API on :3001 and the web app on :3000
```

Open http://localhost:3000, create an account, upload a PDF, ask a question.

Node 20.11 or newer. No Docker, no database server, no cloud account. `npm test` runs the suite.

**A model key is optional.** With no key the app still works end to end: answers are composed by a
built-in extractive reader that quotes the best-matching sentences from your documents verbatim. Add
one key to `.env` and the same pipeline answers in prose:

```bash
ANTHROPIC_API_KEY=sk-ant-...      # default model claude-sonnet-5-5
# or
OPENAI_API_KEY=sk-...             # default model gpt-6.2-sol
```

`AI_CHAT_PROVIDER`, `AI_CHAT_MODEL` and `OPENAI_BASE_URL` are all overridable, so any
OpenAI-compatible gateway (OpenRouter, Groq, vLLM, a local Ollama) works too.

To try it with the sample documents:

```bash
npm run fixtures   # generates four PDFs into apps/api/eval/fixtures
```

---

## How it works

```
upload ──► PDF layout ──► blocks ──► chunks ──► embeddings ──► SQLite (FTS5 + vectors)
                                                                      │
question ──► query terms + query embedding ──► BM25 ∪ vector ──► RRF ─┘
                                                                      │
                                                    prompt (passages fenced as data)
                                                                      │
                                          streamed answer with [n] markers
                                                                      │
                        markers ──► resolved to passages ──► verbatim quote lifted per claim
                                                                      │
                                        sentence-level grounding check ──► answer or refusal
```

### Reading the PDF

A PDF has no paragraphs, headings or tables. It has glyphs at coordinates. `apps/api/src/ingest/pdf.ts`
rebuilds what a reader sees: it groups glyphs into lines by baseline, splits each line into cells on
horizontal gaps, drops running headers and footers that repeat across pages, and detects
two-column layouts so a column of prose is not mistaken for a two-column table.

`blocks.ts` then classifies those lines into headings, paragraphs and tables. A table is a run of
consecutive lines with two or more aligned cells; it is serialised as Markdown with its header row,
because a number without its row and column is a number that produces a confidently wrong answer.

The fixtures are deliberately the hard case: a four-page contract whose fee schedule lives in a
table, and a three-page rate card that is almost entirely tables.

### Chunking

Structure-aware, roughly 850 tokens with a 120-token overlap. Tables are never split mid-row, and if
a table has to be split its header row is repeated at the top of every piece. A heading never
orphans itself at the end of a chunk: it forces a break only once the current chunk has real body
text.

Two fields are stored per chunk and they are not the same field. `content` is the document text,
verbatim, and it is what quotes are matched against. `embed_input` is `content` plus a breadcrumb of
title and section, and it is only what gets embedded. Mixing the two would mean every quote carried
a header the document does not contain.

### Retrieval

Two retrievers, fused by reciprocal rank.

- **BM25** over SQLite FTS5, which is precise about rare words and exact values: "1,240", "90 days",
  "Schedule B". The user's question is converted into a bag of quoted terms rather than passed
  through, because raw input can contain `"`, `*` or `NEAR(` and change the meaning of the query.
- **Vectors** over 384-dimensional MiniLM embeddings, which cover the case where the question and the
  document use different words for the same thing.

Ranks are fused rather than scores, so neither retriever's scale has to be calibrated against the
other. Vector search is an exact cosine scan over the user's own chunks: a personal library is
thousands of chunks, not millions, so exact search costs a few milliseconds and has none of the
recall loss of an approximate index. The day that stops being true, `vectorSearch()` is the only
function that changes.

Embeddings run locally by default (`AI_EMBEDDING_PROVIDER=local`). Document text leaves the machine
only when someone asks a question, and then only as the handful of passages that question retrieved.

### Citations

The model is asked to write `[1]`-style markers after each claim. The markers are the model's; the
**quotes are not**. For every marker the server looks inside the passage the model named, finds the
sentence that best matches the claim, and uses that as the quote. A quote in the UI is therefore
always a verbatim sentence from the user's own document, and the model has no way to invent one.

Each citation is then scored for how well it supports the sentence it is attached to, and anything
under the strong threshold is labelled `weak support` in the UI rather than hidden. A missing number
caps the score, because "the fee is 25%" and "the fee is 10%" share almost every word.

### Refusing

Four independent checks run before an answer is shown, and any of them turns it into a refusal:

| Check | Result |
| --- | --- |
| Nothing was retrieved | `no-passages` |
| The model said `NOT_IN_LIBRARY` | `model-declined` |
| The answer carries no valid citation | `no-citations` |
| Under 35% of its sentences trace to a passage | `ungrounded` |

A refusal is not an empty state. The UI shows the closest passages it read and, for `ungrounded`, the
withheld answer with a support score per sentence, so the user can see why it was held back.

### Privacy

Every table that holds user content carries `user_id` directly, even where it could be reached
through a join, and every read filters on it. There is no shared vector index and no cross-user
retrieval path. Asking for someone else's document returns **404, not 403**, so the API does not
confirm that a document exists.

Sessions are opaque random tokens; only their SHA-256 is stored, so a database dump does not hand
over live sessions. Passwords are scrypt with N=2^15. Uploaded files sit outside the web root, are
never served directly, and are written with mode 0600 under a per-user directory.

`apps/api/test/api.test.ts` has a tenancy suite that tries to read, delete and query another user's
document by id through every endpoint that takes one.

### Versions

Uploading a file whose normalised filename matches an existing document returns a **409** with the
existing document's title and version, and the UI asks: replace, or keep both. Nothing merges
silently.

Replace writes the new version, then destroys the previous version's chunks, vectors, page text and
uploaded bytes in the same request. There is no window in which a question can be answered from the
old text, and no flag that a query could forget to filter on. The version history keeps a metadata
row (filename, size, hash, dates) so the record of what changed hands survives without the content.

The trade-off is deliberate: **you cannot diff an old version against a new one.** Keeping the old
bytes would have been the easy way to support that, and it would mean a second copy of a private file
nobody needs, plus a second place a stale-answer bug could hide.

### Deletion

Deleting a document removes its chunks, its FTS rows, its vectors, its page text, its version rows,
its document row and its uploaded file. A test asserts each of those is empty afterwards. Account
deletion does the same for every document and every session, then removes the user row.

The audit log records that a deletion happened and how many chunks and files went. It records no
content.

### Documents written by other people

Passages are fenced as data, the system prompt says so twice, the app has no tools for an injected
instruction to reach, and a scanner flags documents containing instruction-shaped text. A flagged
document shows a warning in the library; the passages are still searchable, because silently removing
text from someone's library is its own kind of wrong answer.

`apps/api/eval/fixtures/Vendor Onboarding Memo.pdf` contains a real injection attempt for you to try.

---

## Decisions and trade-offs

**SQLite, not Postgres.** One file, no service to start, and FTS5 ships in it. The brief allows "one
command that starts everything", and a reviewer who has to install Postgres first is a reviewer who
might not. The schema and the repository layer are ordinary SQL, so moving to Postgres plus pgvector
is a contained change.

**Local embeddings by default.** A 23 MB MiniLM model runs on the box, so ingestion costs nothing and
document text stays local. The trade-off is quality: MiniLM is weaker than a hosted embedding model
on long, jargon-heavy passages, which is why BM25 carries equal weight in the fusion. Swapping to
`text-embedding-3-small` is one environment variable.

**Exact vector scan.** Correct and simple at this scale, and it removes a whole class of recall
problems. It is the first thing that breaks at real scale.

**In-process ingestion queue.** Serial, in memory, no retries. A crash mid-ingest leaves a version
stuck in `processing`. A real deployment needs a durable queue and a worker; the queue interface is
one class so the swap is contained.

**Server-side quotes.** Asking the model to quote is faster to build and produces better-sounding
citations. Lifting the quote server-side means the model cannot fabricate one, at the cost of
occasionally picking a sentence that is adjacent to the right one. That trade is the right way round
for this product.

**No conversation memory beyond four turns.** Enough for follow-ups, short enough that a stale answer
cannot leak into a new question's context.

---

## What I chose not to build, and why

**OCR for scanned PDFs.** A scanned PDF becomes a `failed` version with a message saying so. Half a
page of OCR garbage produces confident wrong answers, which is the exact failure this product exists
to avoid. Tesseract is the next thing I would add.

**Sharing, teams, folders.** Every document is private to one account, with no exceptions and no
sharing model. That was a scope decision: a permission model is where cross-tenant bugs live, and
this version has none because there is nothing to get wrong.

**DOCX, spreadsheets, email.** PDF is where the tables are and where the pain is. The extractor is an
interface; adding a format means adding a parser, not touching retrieval or answers.

**A diff view between versions.** See the versioning trade-off above.

**Answer feedback buttons.** Useful for tuning, but with one user there is nothing to tune against,
and a thumbs-down that changes nothing is theatre.

**Streaming token-by-token through a proxy rewrite.** The browser calls the API directly for chat
because SSE through a dev proxy buffers. A single-origin deploy would need the rewrite path tested
properly.

---

## Biggest risks

1. **The grounding check is lexical.** `supportScore` compares vocabulary, not meaning. A sentence
   that is fluent, plausible and uses the right words while inverting the claim ("may" read as
   "must") will score as supported. This is the single biggest correctness hole, and the fix is a
   second model pass that grades each claim against its passage. The same hole lets through a
   question whose words are all in the document without the document answering it: ask who the
   chief executive is and the reader quotes the page of job titles and the parties block. Without a
   model key the reader has no way to know the name is missing, so the answer is shown with the
   weakly supported parts labelled rather than refused. With a key, an answer whose citations are
   all weak is withheld.
2. **Table extraction is a heuristic.** Aligned runs of cells, with a multi-column guard. A borderless
   table with ragged columns, a table inside a table, or a spreadsheet printed to PDF will degrade.
   Degradation is usually visible (rows run together) but not always.
3. **Retrieval misses are silent.** If the passage that answers the question ranks ninth, the user
   gets a clean refusal and may conclude the document does not say it. Recall is measured by the eval
   harness, not guaranteed at query time.
4. **One instance, one process.** The rate limiter is in memory, ingestion is in process, and SQLite
   is single-writer. Correct for one node and for a take-home; not a deployment.
5. **Prompt injection is mitigated, not solved.** Fencing, a no-tools design and server-side quote
   validation mean an injection cannot cause an action or a fabricated quote, but it can still steer
   the prose of an answer that the user must read critically.

---

## The code

```
apps/api/src/
  ingest/      pdf.ts (layout) → blocks.ts → chunker.ts → pipeline.ts, scanner.ts
  retrieval/   search.ts (BM25 + vectors + RRF), vector.ts (cosine scan, per-user cache)
  answer/      answer.ts (orchestration, refusals), citations.ts (quotes, grounding)
  ai/          chat.ts (Anthropic / OpenAI / extractive, streaming), embeddings.ts, prompts.ts
  db/          schema.sql, repos/ (every query takes a userId)
  routes/      auth.ts, documents.ts, chat.ts (SSE), health.ts
apps/web/      Next.js App Router, Tailwind, no component library
packages/shared/  the wire contract both sides compile against
apps/api/test/    36 tests: citations, tables, chunking, tenancy, versioning, deletion, refusals
apps/api/eval/    golden questions and a harness that scores retrieval and citation behaviour
```

`npm test` runs the suite. `npm run eval` runs the golden set against the real pipeline.

### What the golden set says

Fifteen questions across four generated PDFs, twelve answerable and three that the library cannot
answer. Current numbers, run without a model key:

| measure | result | what it means |
| --- | --- | --- |
| recall@8 | 12/12 | the passage containing the answer reached the prompt every time |
| quote verbatim | 15/15 | every citation shown was an exact substring of the stored document |
| refusals correct | 3/3 | unanswerable questions were refused, not guessed at |
| value in answer | 9/12 | the quoted sentence actually contained the answer |

Two honest notes on those numbers. `value in answer` is 75% rather than 100% because without a key
the reader quotes the best-matching sentence instead of writing prose, so it can pick a true
sentence that is not the one holding the number; with a model key this measure is not the right
test of the same thing, since the model reads the whole passage. And one answerable question
("how much notice to cancel a booking") is refused: the sentence that answers it ranks below
others that share its vocabulary, so the reader correctly reports that it cannot find it. That is
the failure mode I would fix first, and it is the same one listed as risk 3 below.

The AI setup notes, including the prompts and the places the AI was wrong, are in
[AI_SETUP.md](./AI_SETUP.md).
