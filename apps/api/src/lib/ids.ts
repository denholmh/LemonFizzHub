import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { v7 as uuidv7 } from 'uuid';

/** Time-ordered UUID (v7). Used for every primary key. */
export const newId = (): string => uuidv7();

/** URL-safe random token (256 bits). */
export const randomToken = (): string => randomBytes(32).toString('base64url');

/** Zero-padded numeric code, e.g. "042917". */
export const randomCode = (digits: number): string =>
  randomInt(0, 10 ** digits)
    .toString()
    .padStart(digits, '0');

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
