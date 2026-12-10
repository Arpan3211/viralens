/**
 * Drives the real UI in a headless browser: signs up, uploads a PDF, waits for
 * indexing, asks a question, opens a citation. Used to verify the product
 * visually and to record the demo frames.
 */
import puppeteer from 'puppeteer-core';
import path from 'node:path';
import fs from 'node:fs';

const OUT = process.env.OUT_DIR ?? '/tmp/ui';
const BASE = process.env.WEB_URL ?? 'http://localhost:3000';
const FIXTURES = path.resolve(import.meta.dirname, '../apps/api/eval/fixtures');
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--font-render-hinting=none', '--window-size=1440,920'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
page.on('console', (msg) => {
  if (msg.type() === 'error') console.log('  [browser error]', msg.text().slice(0, 300));
});
page.on('response', (res) => {
  if (res.status() >= 400) console.log(`  [http ${res.status()}] ${res.request().method()} ${res.url()}`);
});

const shot = async (name, fullPage = false) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage });
  console.log(`  shot: ${name}`);
};

try {
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle2' });
  await sleep(400);
  await shot('01-landing');

  await page.goto(`${BASE}/signup`, { waitUntil: 'networkidle2' });
  await page.type('input[type=email]', `demo${Date.now()}@example.com`);
  await page.type('input[type=password]', 'correct horse battery staple');
  await shot('02-signup');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle2' }).catch(() => null), page.click('button[type=submit]')]);
  await sleep(1200);
  await shot('03-empty');

  await page.waitForSelector('input[type=file]', { timeout: 20000 });
  for (const name of ['Northwind Master Services Agreement.pdf', 'Talent Rate Card 2026.pdf', 'Vendor Onboarding Memo.pdf']) {
    const input = await page.$('input[type=file]');
    await input.uploadFile(path.join(FIXTURES, name));
    await sleep(1200);
  }
  await sleep(1500);
  await shot('04-indexing');
  await sleep(9000);
  await shot('05-library');

  await page.type('textarea', 'How much notice is needed to terminate the agreement for convenience?');
  await sleep(200);
  await page.keyboard.press('Enter');
  await sleep(700);
  await shot('06-thinking');
  await sleep(6000);
  await shot('07-answer');

  const chip = await page.$('button[title*="p."]');
  if (chip) {
    await chip.click();
    await sleep(1200);
    await shot('08-source');
  }

  await page.keyboard.press('Escape');
  await sleep(300);
  await page.type('textarea', 'What is the day rate for a Staff Engineer in EMEA?');
  await page.keyboard.press('Enter');
  await sleep(7000);
  await shot('09-table-answer');

  await page.type('textarea', 'Who is the chief executive of Northwind?');
  await page.keyboard.press('Enter');
  await sleep(7000);
  await shot('10-refusal');
} catch (err) {
  console.log('FAILED:', err.message, 'at', page.url());
  console.log('  body:', (await page.evaluate(() => document.body.innerText)).slice(0, 400).replace(/\n/g, ' | '));
} finally {
  await browser.close();
}
console.log('done');
