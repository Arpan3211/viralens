import crypto from 'node:crypto';

/** Short, URL-safe, collision-resistant ids. 12 chars of base64url = 72 bits. */
export function newId(prefix?: string): string {
  const raw = crypto.randomBytes(9).toString('base64url');
  return prefix ? `${prefix}_${raw}` : raw;
}

export function sha256(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function nowIso(): string {
  return new Date().toISOString();
}
