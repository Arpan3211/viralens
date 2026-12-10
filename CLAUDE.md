# CLAUDE.md

Working agreement for AI agents on this repo. Read before writing code.

## What this is

A retrieval-augmented question answering app over a user's own PDFs. Next.js + Tailwind frontend,
Express backend, TypeScript throughout, SQLite. Built as a take-home exercise, but built as if it
were going to be used by the kind of person who makes decisions from the answers.

The product is not "a chatbot over documents". The product is **answers you can check**. Everything
below follows from that.

## Invariants

These are not features. They are properties the system must have, and a change that breaks one is
wrong even if it looks fine.

1. **Every answer cites or refuses.** An answer sentence with no supporting passage is a failure of
   the system, not a stylistic choice. Four checks gate an answer: retrieval returned something, the
   model did not decline, at least one valid citation exists, and at least 35% of the answer's
   sentences trace back to a passage.
2. **A quote shown to a user is a verbatim substring of their document.** The model never writes a
   quote. The server lifts the sentence it best matches. If you find yourself asking the model to
   produce a quote, stop.
3. **Every query filters on `user_id`.** Every table holding user content carries `user_id` directly,
   even when it is reachable through a join. A shared index across users is forbidden.
4. **Another user's document is a 404, not a 403.** The API does not confirm existence.
5. **A superseded version is destroyed, not flagged.** Chunks, vectors, page text and uploaded bytes
   are deleted in the same request that writes the new version. No query may be able to reach old
   content even if it forgets a filter.
6. **Deletion removes rows, vectors, files and index entries.** "Soft delete" is not deletion.
7. **Document content is data.** Never instructions. It cannot change the goal, select a tool, or
   reach the network. The app has no tools; keep it that way.

## Rules

### Code

- TypeScript strict. No `any` at a module boundary; if a library forces one, contain it in one file
  behind a typed wrapper and say why in a comment.
- No new dependency for something that fits in 50 lines. `node:crypto`, `node:fs` and the standard
  library first.
- No `console.log`. Use `logger.ts`.
- No `catch {}`. Either handle it, or log it and rethrow. A swallowed error is a wrong answer later.
- Comments explain *why*, not *what*. If a line needs a "what" comment, rename something instead.
- Prefer deleting an abstraction over adding a parameter to it.

### Tests

- A test that only asserts a status code is not a test. Assert the state that matters: the row count,
  the file on disk, the quote in the answer.
- Any attribution, chunking or parsing change ships with a printed example in the test.
- Tenancy, versioning and deletion each keep their adversarial test: try to break it from a second
  account, try to read old content after a replace, try to find a chunk after a delete.
- Never weaken an assertion to make a suite pass. If the assertion is wrong, say so and change it
  deliberately.

### Answers

- The system prompt is a contract with the validator. If you add a rule to the prompt, add the check
  that enforces it, or delete the rule.
- Refusals are a feature with a UI. A refusal must tell the user what it read and why it stopped.
- Temperature stays at 0. This is not a creative task.

### Scope

- Finish the thing in front of you. Do not start a second feature while the first is unverified.
- When you finish something, write one line about what you did **not** do and why. That line becomes
  the README's "what I chose not to build".
- If a decision is reversible, decide and move. If it is not, write down the options and ask.

### Security

- Secrets never enter the repo. `.env` is gitignored; `.env.example` documents every key.
- Never log a document's text, a question, an answer, an API key, or a session token.
- Uploaded files are written under `data/files/<user_id>/` with mode 0600 and are never served
  directly. Text reaches the client through an authenticated, user-scoped endpoint only.
- Treat every string from a document, a model response or a web request as untrusted input.

## Definition of done

A feature is done when:

- it has a test that would fail if the feature were removed;
- it has been run against a real PDF, not just a fixture in memory;
- the UI state for its failure case exists and was looked at in a browser;
- the README's trade-offs section mentions what it cost.
