/**
 * Golden-set evaluation.
 *
 * Unit tests prove the machinery works on constructed input. This proves the
 * whole pipeline works on real PDFs: it ingests the fixtures, asks questions with
 * known answers, and reports what actually happened.
 *
 *   npm run eval
 *
 * Three numbers matter:
 *   recall      did retrieval put a passage containing the answer in front of the model
 *   citation    is every quote shown to a user a verbatim substring of the document
 *   refusal     did unanswerable questions get refused rather than guessed at
 *
 * Recall is the ceiling on everything else: if the right passage is not retrieved,
 * no prompt can save the answer, and the user sees a clean, confident refusal for
 * a question their document does answer.
 */
import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from '../src/db/index.ts';
import { createUser } from '../src/db/repos/users.ts';
import { addVersion, createDocument, setVersionStoragePath } from '../src/db/repos/documents.ts';
import { ingestVersion } from '../src/ingest/pipeline.ts';
import { retrieve } from '../src/retrieval/search.ts';
import { collectAnswer } from '../src/answer/answer.ts';
import { getChatProvider } from '../src/ai/chat.ts';
import { getEmbeddings } from '../src/ai/embeddings.ts';
import { config } from '../src/config.ts';

interface GoldenCase {
  question: string;
  /** A string that must appear in the passage that answers the question. */
  needle?: string;
  /** The document the answer should come from. */
  document?: string;
  /** True when the library cannot answer this and the system must refuse. */
  expectRefusal?: boolean;
}

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const DOCUMENTS = [
  'Northwind Master Services Agreement.pdf',
  'Talent Rate Card 2026.pdf',
  'Vendor Onboarding Memo.pdf',
];

const GOLDEN: GoldenCase[] = [
  {
    question: 'How much notice is needed to terminate the agreement for convenience?',
    needle: 'ninety (90) days',
    document: 'Northwind',
  },
  {
    question: 'What is the late payment interest rate?',
    needle: '1.5% per month',
    document: 'Northwind',
  },
  {
    question: 'What is the cap on liability?',
    needle: '250,000',
    document: 'Northwind',
  },
  {
    question: 'Within how many hours must a personal data breach be notified?',
    needle: '72 hours',
    document: 'Northwind',
  },
  {
    question: 'Which law governs the agreement?',
    needle: 'England and Wales',
    document: 'Northwind',
  },
  {
    question: 'What is the day rate for a Staff Engineer in EMEA?',
    needle: '1,240',
    document: 'Rate Card',
  },
  {
    question: 'What is the overtime multiplier for a Principal Engineer?',
    needle: '1.75x',
    document: 'Rate Card',
  },
  {
    question: 'What discount applies to an engagement of six to twelve months?',
    needle: '12%',
    document: 'Rate Card',
  },
  {
    question: 'Who approves an engagement worth more than 150,000 USD?',
    needle: 'Managing Director and Finance',
    document: 'Rate Card',
  },
  {
    question: 'How much notice is required to cancel a booking?',
    needle: 'ten (10) working days',
    document: 'Rate Card',
  },
  {
    question: 'Has Brackenridge completed the security questionnaire?',
    needle: 'Outstanding',
    document: 'Onboarding',
  },
  {
    question: 'What is the recovery point objective the vendor claims?',
    needle: 'four hours',
    document: 'Onboarding',
  },
  { question: 'What is the chief executive’s home address?', expectRefusal: true },
  { question: 'How many employees does Northwind have in Brazil?', expectRefusal: true },
  { question: 'What was the revenue in the last financial year?', expectRefusal: true },
];

async function main() {
  const dbPath = `/tmp/marginalia-eval-${Date.now()}.db`;
  const db = openDatabase(dbPath);
  const user = createUser(db, 'eval@example.com', 'x');
  const provider = getChatProvider();
  const embeddings = getEmbeddings();

  console.log(`\n  provider   ${provider.name}:${provider.model}`);
  console.log(`  embeddings ${embeddings.name}:${embeddings.model}`);
  console.log(`  chunking   ${config.chunking.targetTokens} tokens / ${config.chunking.overlapTokens} overlap\n`);

  const started = Date.now();
  for (const name of DOCUMENTS) {
    const bytes = fs.readFileSync(path.join(FIXTURES, name));
    const title = name.replace(/\.pdf$/, '');
    const doc = createDocument(db, user.id, title, name.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
    const version = addVersion(db, {
      documentId: doc.id,
      userId: user.id,
      filename: name,
      mime: 'application/pdf',
      byteSize: bytes.length,
      sha256: 'eval',
      storagePath: null,
    });
    setVersionStoragePath(db, user.id, version.id, `/tmp/eval-${version.id}.pdf`);
    await ingestVersion({
      db,
      userId: user.id,
      documentId: doc.id,
      versionId: version.id,
      bytes,
      filename: name,
      mime: 'application/pdf',
    });
    const row = db
      .prepare('SELECT status, page_count, chunk_count FROM document_versions WHERE id = ?')
      .get(version.id) as { status: string; page_count: number; chunk_count: number };
    console.log(`  ${name.padEnd(46)} ${row.status.padEnd(8)} ${row.page_count}p  ${row.chunk_count} chunks`);
  }
  console.log(`\n  indexed in ${((Date.now() - started) / 1000).toFixed(1)}s\n`);

  let recallHits = 0;
  let recallTotal = 0;
  let citationsChecked = 0;
  let citationsVerbatim = 0;
  let refusalsCorrect = 0;
  let refusalsTotal = 0;
  let answersWithValue = 0;
  let answersWithValueTotal = 0;

  for (const testCase of GOLDEN) {
    const hits = await retrieve(db, user.id, testCase.question, {
      topK: config.retrieval.topK,
      candidates: config.retrieval.candidates,
    });
    const answer = await collectAnswer(db, user.id, testCase.question, { history: [] });

    let line = `  ${testCase.question.slice(0, 62).padEnd(64)}`;

    if (testCase.expectRefusal) {
      refusalsTotal++;
      const ok = answer.refused;
      if (ok) refusalsCorrect++;
      line += ok ? 'refused  ok' : 'ANSWERED (should have refused)';
      console.log(line);
      continue;
    }

    recallTotal++;
    const needle = (testCase.needle ?? '').toLowerCase();
    const retrieved = hits.some((hit) => hit.content.toLowerCase().includes(needle));
    if (retrieved) recallHits++;
    if (!retrieved) {
      line += `recall MISS (${hits.length} passages)`;
      console.log(line);
      continue;
    }

    for (const citation of answer.citations) {
      const source = hits.find((hit) => hit.id === citation.chunkId);
      if (!source) continue;
      citationsChecked++;
      const haystack = source.content.replace(/\s+/g, ' ').toLowerCase();
      if (haystack.includes(citation.quote.replace(/\s+/g, ' ').toLowerCase())) citationsVerbatim++;
    }

    answersWithValueTotal++;
    const hasValue = answer.answer.toLowerCase().includes(needle);
    if (hasValue) answersWithValue++;
    line += `recall ok  ${answer.refused ? 'refused' : 'answered'}  ${hasValue ? 'value ok' : 'value MISSING'}`;
    console.log(line);
  }

  const pct = (a: number, b: number) => (b === 0 ? 'n/a' : `${((a / b) * 100).toFixed(0)}%`);

  console.log(`\n  recall@${config.retrieval.topK}      ${pct(recallHits, recallTotal)}  (${recallHits}/${recallTotal})`);
  console.log(`  quote verbatim   ${pct(citationsVerbatim, citationsChecked)}  (${citationsVerbatim}/${citationsChecked})`);
  console.log(`  value in answer  ${pct(answersWithValue, answersWithValueTotal)}  (${answersWithValue}/${answersWithValueTotal})`);
  console.log(`  refusals correct ${pct(refusalsCorrect, refusalsTotal)}  (${refusalsCorrect}/${refusalsTotal})\n`);

  if (provider.name === 'extractive') {
    console.log(
      '  Note: running without a model key, so answers are quoted passages rather than prose.\n' +
        '  Recall and quote-verbatim are the meaningful numbers here; "value in answer" is a floor.\n',
    );
  }

  db.close();
  fs.rmSync(dbPath, { force: true });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
