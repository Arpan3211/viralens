#!/usr/bin/env node
/**
 * One command, two servers. The API and the web app are separate processes on
 * purpose (the brief asks for an Express backend), so this starts both, keeps
 * their output prefixed, and takes them down together on Ctrl-C.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const root = path.resolve(import.meta.dirname, '..');
const prod = process.argv.includes('--prod');

if (!fs.existsSync(path.join(root, '.env'))) {
  console.error('No .env found. Run: npm run setup');
  process.exit(1);
}

const colours = { api: '\x1b[38;5;179m', web: '\x1b[38;5;110m', reset: '\x1b[0m' };

const children = [];

function run(name, command, args, cwd) {
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, FORCE_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });
  const prefix = `${colours[name] ?? ''}[${name}]${colours.reset}`;
  const pipe = (stream, target) => {
    let buffer = '';
    stream.on('data', (data) => {
      buffer += data.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) target.write(`${prefix} ${line}\n`);
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(`${prefix} exited with code ${code}`);
      shutdown(code);
    }
  });
  children.push(child);
  return child;
}

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(code), 400);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

run('api', 'npm', ['run', prod ? 'start' : 'dev', '--workspace', '@marginalia/api'], root);
run('web', 'npm', ['run', prod ? 'start' : 'dev', '--workspace', '@marginalia/web'], root);

setTimeout(() => {
  console.log('');
  console.log('  Marginalia is starting.');
  console.log('  Web   http://localhost:3000');
  console.log('  API   http://localhost:3001/api/health');
  console.log('');
}, 1500);
