#!/usr/bin/env node
// One-time setup: .env, data dir, demo fixtures.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve(import.meta.dirname, '..');
const envPath = path.join(root, '.env');
const examplePath = path.join(root, '.env.example');

if (!fs.existsSync(envPath)) {
  let env = fs.readFileSync(examplePath, 'utf8');
  env = env.replace(/^SESSION_SECRET=.*$/m, `SESSION_SECRET=${crypto.randomBytes(32).toString('base64url')}`);
  fs.writeFileSync(envPath, env);
  console.log('created .env from .env.example');
} else {
  console.log('.env already exists, leaving it alone');
}

fs.mkdirSync(path.join(root, 'data'), { recursive: true });
console.log('ready. next: npm run dev');
