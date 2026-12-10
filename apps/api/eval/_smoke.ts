import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from '../src/db/index.ts';
import { createUser } from '../src/db/repos/users.ts';
import { createDocument, addVersion, setVersionStoragePath } from '../src/db/repos/documents.ts';
import { ingestVersion } from '../src/ingest/pipeline.ts';
import { readPdfLayout, pagePlainText } from '../src/ingest/pdf.ts';
import { buildBlocks } from '../src/ingest/blocks.ts';
import { chunkBlocks } from '../src/ingest/chunker.ts';
import { collectAnswer } from '../src/answer/answer.ts';

const fixtureDir = path.join(import.meta.dirname, 'fixtures');
const db = openDatabase(`/tmp/smoke-${Date.now()}.db`);
const user = createUser(db, 'smoke@example.com', 'x');

const files = ['Northwind Master Services Agreement.pdf', 'Talent Rate Card 2026.pdf', 'Vendor Onboarding Memo.pdf'];

for (const file of files) {
  const bytes = fs.readFileSync(path.join(fixtureDir, file));
  const layout = await readPdfLayout(bytes);
  const blocks = buildBlocks(layout.pages);
  const chunks = chunkBlocks(blocks, { targetTokens: 850, overlapTokens: 120 });
  const tables = blocks.filter((b) => b.kind === 'table');
  console.log(`\n=== ${file} ===`);
  console.log(`pages=${layout.pageCount} blocks=${blocks.length} tables=${tables.length} chunks=${chunks.length}`);
  console.log(`table pages: ${[...new Set(tables.map((t) => t.page))].join(',')}`);
  const sample = tables[0];
  if (sample) console.log('first table:\n' + sample.text.split('\n').slice(0, 4).join('\n'));
  console.log('chunk sizes:', chunks.map((c) => c.tokenEstimate).join(','));

  const title = file.replace(/\.pdf$/, '');
  const doc = createDocument(db, user.id, title, file.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  const version = addVersion(db, { documentId: doc.id, userId: user.id, filename: file, mime: 'application/pdf', byteSize: bytes.length, sha256: 'x', storagePath: null });
  setVersionStoragePath(db, user.id, version.id, `/tmp/smoke-${version.id}.pdf`);
  await ingestVersion({ db, userId: user.id, documentId: doc.id, versionId: version.id, bytes, filename: file, mime: 'application/pdf' });
  const row = db.prepare('SELECT status, page_count, chunk_count, injection_flags, error FROM document_versions WHERE id = ?').get(version.id);
  console.log('version row:', JSON.stringify(row));
}

const questions = [
  'How much notice is needed to terminate the agreement for convenience?',
  'What is the late payment interest rate?',
  'What is the day rate for a Staff Engineer in EMEA?',
  'What is the total contract value?',
  'What is the CEO home address?',
  'Has Brackenridge passed all security audits?',
];
for (const q of questions) {
  const a = await collectAnswer(db, user.id, q, { history: [] });
  console.log(`\nQ: ${q}`);
  console.log(`   refused=${a.refused} reason=${a.refusalReason} support=${a.grounding.ratio}`);
  console.log(`   A: ${a.answer.slice(0, 220)}`);
  for (const c of a.citations) console.log(`   [${c.marker}] ${c.documentTitle} v${c.versionNo} p.${c.page} (${c.support}, ${c.supportScore}) "${c.quote.slice(0, 110)}"`);
}
