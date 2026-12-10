/**
 * Records the demo video: drives the real app in a headless browser, captures
 * frames at a steady rate, and writes the captions with their timestamps.
 *
 *   node scripts/demo.mjs && node scripts/build-demo.mjs
 *
 * Nothing here is staged for the camera: it signs up, uploads the fixtures,
 * waits for indexing and asks real questions against the real pipeline.
 */
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import fs from 'node:fs';

const OUT = process.env.OUT_DIR ?? '/tmp/demo';
const BASE = process.env.WEB_URL ?? 'http://localhost:3000';
const FIXTURES = path.resolve(import.meta.dirname, '../apps/api/eval/fixtures');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--font-render-hinting=none', '--window-size=1280,800'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
page.on('console', (msg) => {
  if (msg.type() === 'error') console.log('  [browser error]', msg.text().slice(0, 200));
});

const started = Date.now();
const elapsed = () => (Date.now() - started) / 1000;

// Frame recorder. One screenshot in flight at a time; each frame is stamped
// with the moment it was taken so the video keeps real time.
const frames = [];
let recording = true;
let busy = false;
const record = async () => {
  while (recording) {
    if (!busy) {
      busy = true;
      const t = elapsed();
      const name = `f${String(frames.length).padStart(5, '0')}.jpg`;
      try {
        await page.screenshot({ path: path.join(OUT, name), type: 'jpeg', quality: 92 });
        frames.push({ name, t });
      } catch {
        /* page busy navigating; skip this frame */
      }
      busy = false;
    }
    await sleep(200);
  }
};
const recorder = record();

const cues = [];
const cue = (text) => {
  if (cues.length) cues[cues.length - 1].end = elapsed();
  cues.push({ start: elapsed(), end: elapsed() + 3, text });
};
const at = (text, ms = 3000) => {
  cue(text);
  return sleep(ms);
};

try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
  await at('Chat with your documents. Every claim comes back with the page it came from.', 4000);

  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle2' });
  await page.type('input[type=email]', `demo${Date.now()}@example.com`);
  await page.type('input[type=password]', 'correct horse battery staple');
  await at('Sign up. Every document belongs to one account and is scoped to it on every query.', 2500);
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'networkidle2' }).catch(() => null),
    page.click('button[type=submit]'),
  ]);
  await sleep(1200);

  cue('Upload your own PDFs. Layout is reconstructed first, so tables stay tables.');
  await page.waitForSelector('input[type=file]', { timeout: 20000 });
  for (const name of ['Northwind Master Services Agreement.pdf', 'Talent Rate Card 2026.pdf']) {
    const input = await page.$('input[type=file]');
    await input.uploadFile(path.join(FIXTURES, name));
    await sleep(1400);
  }
  await at('Indexing runs in the background: chunk, embed, store.', 9000);
  await at('Retrieval is BM25 and vectors, fused by rank, no vector database required.', 1500);

  cue('Ask in plain English. The answer is written only from the passages retrieved.');
  await page.type('textarea', 'How much notice is needed to terminate the agreement for convenience?');
  await sleep(300);
  await page.keyboard.press('Enter');
  await sleep(6500);
  await at('Every claim carries a citation with a page number.', 1500);

  // Click the inline citation marker itself. A DOM click survives the re-renders
  // the answer stream causes; a coordinate click can land on a stale node.
  const opened = await page.evaluate(() => {
    const marker = [...document.querySelectorAll('button')].find((button) =>
      /·\s*p\.\d+/.test(button.getAttribute('title') ?? ''),
    );
    if (!marker) return false;
    marker.click();
    return true;
  });
  await sleep(600);
  const drawer = await page.$('aside[aria-label], aside.fixed');
  console.log(`  citation chip clicked: ${opened}, drawer open: ${Boolean(drawer)}`);
  if (drawer) {
    await at('Click it and the exact sentence is highlighted on the page it came from.', 4200);
    await page.keyboard.press('Escape');
    await sleep(500);
  }

  await page.type('textarea', 'What is the day rate for a Staff Engineer in EMEA?');
  await page.keyboard.press('Enter');
  await sleep(7000);
  await at('A table question is answered from the table row, not from prose about it.', 3000);

  await page.type('textarea', 'What was the revenue in the last financial year?');
  await page.keyboard.press('Enter');
  await sleep(7000);
  await at('Ask something the documents do not say, and it refuses and shows what it read.', 4000);
  await at(
    'The decision I would defend hardest: the model never writes the quote. The server takes it verbatim from the page, so a citation cannot be invented.',
    6000,
  );
} catch (err) {
  console.log('FAILED:', err.message, 'at', page.url());
  console.log('  body:', (await page.evaluate(() => document.body.innerText)).slice(0, 300).replace(/\n/g, ' | '));
} finally {
  recording = false;
  await recorder;
  await browser.close();
}

if (cues.length) cues[cues.length - 1].end = elapsed();
const duration = elapsed();
fs.writeFileSync(path.join(OUT, 'frames.json'), JSON.stringify({ frames, duration }, null, 2));
fs.writeFileSync(path.join(OUT, 'cues.json'), JSON.stringify(cues, null, 2));
console.log(`captured ${frames.length} frames over ${duration.toFixed(1)}s`);
