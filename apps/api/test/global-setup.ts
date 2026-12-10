import fs from 'node:fs';
import path from 'node:path';

export default function setup() {
  const dir = path.resolve(import.meta.dirname, '../../../data/test');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}
