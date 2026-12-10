import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';

/**
 * Uploads live outside the web root and are never served directly: the only way
 * to read a document's text is through an authenticated endpoint that scopes by
 * user. The path includes the user id so a stray file is easy to attribute.
 */
export function writeUpload(userId: string, versionId: string, ext: string, bytes: Buffer): string {
  const dir = path.join(config.filesDir, userId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, `${versionId}${ext}`);
  fs.writeFileSync(target, bytes, { mode: 0o600 });
  return target;
}

export function removeFile(storagePath: string | null | undefined): boolean {
  if (!storagePath) return false;
  try {
    fs.unlinkSync(storagePath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

export function removeUserFiles(userId: string): number {
  const dir = path.join(config.filesDir, userId);
  if (!fs.existsSync(dir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(dir)) {
    fs.unlinkSync(path.join(dir, entry));
    count++;
  }
  fs.rmdirSync(dir);
  return count;
}
