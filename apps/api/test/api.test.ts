import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { app, ask, signup, upload, uploadAndIngest, useProvider, oracleProvider } from './helpers.ts';
import { db } from '../src/db/index.ts';
import { config } from '../src/config.ts';
import { ftsSearch } from '../src/db/repos/chunks.ts';

const CONTRACT = 'Northwind Master Services Agreement.pdf';
const CONTRACT_V2 = 'Northwind Master Services Agreement v2.pdf';
const RATE_CARD = 'Talent Rate Card 2026.pdf';
const MEMO = 'Vendor Onboarding Memo.pdf';

function chunkCountForVersion(versionId: string): number {
  return (db().prepare('SELECT COUNT(*) AS n FROM chunks WHERE version_id = ?').get(versionId) as { n: number }).n;
}

describe('accounts', () => {
  it('signs up, rejects a duplicate email and a weak password', async () => {
    const email = `dup${Date.now()}@example.com`;
    const first = await request(app).post('/api/auth/signup').send({ email, password: 'correct horse battery' });
    expect(first.status).toBe(201);
    const second = await request(app).post('/api/auth/signup').send({ email, password: 'correct horse battery' });
    expect(second.status).toBe(409);
    const weak = await request(app)
      .post('/api/auth/signup')
      .send({ email: `weak${Date.now()}@example.com`, password: 'short' });
    expect(weak.status).toBe(400);
  });

  it('logs in and refuses a wrong password', async () => {
    const { email } = await signup();
    const good = await request(app).post('/api/auth/login').send({ email, password: 'correct horse battery' });
    expect(good.status).toBe(200);
    const bad = await request(app).post('/api/auth/login').send({ email, password: 'wrong password here' });
    expect(bad.status).toBe(401);
  });

  it('refuses an unauthenticated library read', async () => {
    const res = await request(app).get('/api/documents');
    expect(res.status).toBe(401);
  });
});

describe('upload and ingest', () => {
  it('turns a table-heavy PDF into a ready, searchable document', async () => {
    const { agent } = await signup();
    const doc = await uploadAndIngest(agent, CONTRACT);
    expect(doc.status).toBe('ready');
    expect(doc.currentVersion).toBe(1);
    expect(doc.chunkCount).toBeGreaterThan(2);
    const detail = await agent.get(`/api/documents/${doc.id}`);
    expect(detail.body.document.versions[0].pageCount).toBe(4);
    const chunks = await agent.get(`/api/documents/${doc.id}/chunks`);
    const contents = chunks.body.chunks.map((c: { content: string }) => c.content).join('\n');
    expect(contents).toContain('| M3 | Production launch and handover | 120,000 | Net 45 from invoice |');
  });

  it('flags a document that contains text addressed to an AI', async () => {
    const { agent } = await signup();
    const doc = await uploadAndIngest(agent, MEMO);
    expect(doc.injectionFlags).toContain('instruction-override');
  });

  it('asks before merging a filename that already exists', async () => {
    const { agent } = await signup();
    await uploadAndIngest(agent, CONTRACT);
    const again = await upload(agent, CONTRACT);
    expect(again.status).toBe(409);
    expect(again.body.error.details.code).toBe('filename_exists');
    expect(again.body.error.details.options).toEqual(['replace', 'keep']);
  });

  it('keeps both documents when told to keep both', async () => {
    const { agent } = await signup();
    const first = await uploadAndIngest(agent, CONTRACT);
    const second = await uploadAndIngest(agent, CONTRACT, { mode: 'keep' });
    expect(second.id).not.toBe(first.id);
    expect((await agent.get('/api/documents')).body.documents).toHaveLength(2);
  });
});

describe('a newer version replaces the old one everywhere', () => {
  it('supersedes v1, destroys its content, and answers only from v2', async () => {
    const { agent, userId } = await signup();
    useProvider(oracleProvider('forty-five (45)'));

    const v1 = await uploadAndIngest(agent, CONTRACT);
    const v1VersionId = v1.versions[0]!.id;
    expect(chunkCountForVersion(v1VersionId)).toBeGreaterThan(0);
    const v1File = db()
      .prepare('SELECT storage_path FROM document_versions WHERE id = ?')
      .get(v1VersionId) as { storage_path: string | null };
    expect(v1File.storage_path && fs.existsSync(v1File.storage_path)).toBe(true);

    const v2 = await uploadAndIngest(agent, CONTRACT_V2, { mode: 'replace', filename: CONTRACT });
    expect(v2.id).toBe(v1.id);
    expect(v2.currentVersion).toBe(2);

    expect(chunkCountForVersion(v1VersionId)).toBe(0);
    const pages = db().prepare('SELECT COUNT(*) AS n FROM document_pages WHERE version_id = ?').get(v1VersionId) as { n: number };
    expect(pages.n).toBe(0);
    expect(fs.existsSync(v1File.storage_path!)).toBe(false);

    expect(ftsSearch(db(), userId, '"ninety"', 10)).toHaveLength(0);
    expect(ftsSearch(db(), userId, '"forty"', 10).length).toBeGreaterThan(0);

    const answer = await ask(agent, 'How much notice is needed to terminate for convenience?');
    expect(answer.refused).toBe(false);
    expect(answer.citations.every((c) => c.versionNo === 2)).toBe(true);
    expect(answer.answer).toContain('forty-five');
    expect(answer.answer).not.toContain('ninety');
  });

  it('reports the version history without keeping the old text', async () => {
    const { agent } = await signup();
    const v1 = await uploadAndIngest(agent, CONTRACT);
    await uploadAndIngest(agent, CONTRACT_V2, { mode: 'replace', filename: CONTRACT });
    const detail = await agent.get(`/api/documents/${v1.id}`);
    const versions = detail.body.document.versions;
    expect(versions).toHaveLength(2);
    expect(versions[0].versionNo).toBe(2);
    expect(versions[0].supersededAt).toBeNull();
    expect(versions[1].versionNo).toBe(1);
    expect(versions[1].supersededAt).not.toBeNull();
    expect(versions[1].chunkCount).toBe(0);
  });
});

describe('deletion', () => {
  it('removes the document, its chunks, its index rows and its files', async () => {
    const { agent, userId } = await signup();
    const doc = await uploadAndIngest(agent, RATE_CARD);
    const versionId = doc.versions[0]!.id;
    const stored = db()
      .prepare('SELECT storage_path FROM document_versions WHERE id = ?')
      .get(versionId) as { storage_path: string | null };
    expect(fs.existsSync(stored.storage_path!)).toBe(true);

    expect((await agent.delete(`/api/documents/${doc.id}`)).status).toBe(200);

    expect((await agent.get(`/api/documents/${doc.id}`)).status).toBe(404);
    const rows = db()
      .prepare('SELECT COUNT(*) AS n FROM chunks WHERE document_id = ? AND user_id = ?')
      .get(doc.id, userId) as { n: number };
    expect(rows.n).toBe(0);
    const fts = db().prepare('SELECT COUNT(*) AS n FROM chunks_fts WHERE user_id = ?').get(userId) as { n: number };
    expect(fts.n).toBe(0);
    const versions = db().prepare('SELECT COUNT(*) AS n FROM document_versions WHERE document_id = ?').get(doc.id) as { n: number };
    expect(versions.n).toBe(0);
    expect(fs.existsSync(stored.storage_path!)).toBe(false);
  });

  it('takes everything with it when the account is deleted', async () => {
    const { agent, userId } = await signup();
    await uploadAndIngest(agent, RATE_CARD);
    expect((await agent.delete('/api/auth/account')).status).toBe(200);
    const docs = db().prepare('SELECT COUNT(*) AS n FROM documents WHERE user_id = ?').get(userId) as { n: number };
    expect(docs.n).toBe(0);
    expect(fs.existsSync(path.join(config.filesDir, userId))).toBe(false);
  });
});

describe('documents are private to their owner', () => {
  it('hides another user document behind a 404, not a 403', async () => {
    const alice = await signup();
    const bob = await signup();
    const doc = await uploadAndIngest(alice.agent, CONTRACT);

    expect((await bob.agent.get(`/api/documents/${doc.id}`)).status).toBe(404);
    expect((await bob.agent.get(`/api/documents/${doc.id}/chunks`)).status).toBe(404);
    expect((await bob.agent.delete(`/api/documents/${doc.id}`)).status).toBe(404);
    expect((await bob.agent.get('/api/documents')).body.documents).toHaveLength(0);
  });

  it('cannot be answered from another user library', async () => {
    const alice = await signup();
    const bob = await signup();
    await uploadAndIngest(alice.agent, CONTRACT);
    useProvider(oracleProvider('ninety (90)'));

    const aliceAnswer = await ask(alice.agent, 'How much notice is needed to terminate for convenience?');
    expect(aliceAnswer.refused).toBe(false);

    const bobAnswer = await ask(bob.agent, 'How much notice is needed to terminate for convenience?');
    expect(bobAnswer.refused).toBe(true);
    expect(bobAnswer.refusalReason).toBe('no-passages');
    expect(bobAnswer.sources).toHaveLength(0);
  });

  it('refuses a page read for a document it does not own', async () => {
    const alice = await signup();
    const bob = await signup();
    const doc = await uploadAndIngest(alice.agent, CONTRACT);
    const versionId = doc.versions[0]!.id;
    const res = await bob.agent.get(`/api/documents/${doc.id}/versions/${versionId}/pages?from=1&to=1`);
    expect(res.status).toBe(404);
  });
});

describe('answers refuse rather than guess', () => {
  it('refuses when the library does not contain the answer', async () => {
    const { agent } = await signup();
    await uploadAndIngest(agent, RATE_CARD);
    useProvider(oracleProvider('a needle that is not in the document'));
    const answer = await ask(agent, 'What is the chief executive home address?');
    expect(answer.refused).toBe(true);
    expect(answer.answer).toContain("couldn't find");
  });

  it('refuses an answer that cites nothing', async () => {
    const { agent } = await signup();
    await uploadAndIngest(agent, CONTRACT);
    useProvider(oracleProvider(() => 'The fee is 25% of revenue and the notice period is ninety days.'));
    const answer = await ask(agent, 'What is the notice period?');
    expect(answer.refused).toBe(true);
    expect(answer.refusalReason).toBe('no-citations');
  });

  it('refuses when the whole answer is unsupported by any passage', async () => {
    const { agent } = await signup();
    await uploadAndIngest(agent, CONTRACT);
    useProvider(
      oracleProvider(
        () =>
          'The company plans to open three new offices in Lisbon next year [1]. Headcount will double by the spring [1].',
      ),
    );
    const answer = await ask(agent, 'What are the expansion plans?');
    expect(answer.refused).toBe(true);
    expect(answer.refusalReason).toBe('ungrounded');
    expect(answer.grounding.ratio).toBeLessThan(0.35);
  });

  it('returns a citation whose quote is verbatim from the document', async () => {
    const { agent } = await signup();
    await uploadAndIngest(agent, RATE_CARD);
    useProvider(oracleProvider('1,240'));
    const answer = await ask(agent, 'What is the day rate for a Staff Engineer in EMEA?');
    expect(answer.refused).toBe(false);
    const citation = answer.citations[0]!;
    expect(citation.quote).toContain('1,240');
    const list = await agent.get('/api/documents');
    const chunks = await agent.get(`/api/documents/${list.body.documents[0].id}/chunks`);
    const all = chunks.body.chunks.map((c: { content: string }) => c.content).join('\n');
    expect(all.replace(/\s+/g, ' ')).toContain(citation.quote.replace(/\s+/g, ' '));
  });
});
