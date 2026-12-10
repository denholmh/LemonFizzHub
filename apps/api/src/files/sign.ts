import { createHmac } from 'node:crypto';
import { safeEqual } from '../lib/ids';

/**
 * Signed file links. Images and downloads are loaded by <img>, the phone's image view and the
 * browser, none of which send the sign-in token, so the API hands out links that work for a few
 * hours to people allowed to see the file when it lists the messages.
 *
 * Links expire on a six-hour grid (valid for six to twelve hours), so the same file has the same
 * link for a while and browsers can cache it.
 */
const STEP_SECONDS = 6 * 60 * 60;

export class FileLinks {
  private readonly key: Buffer;

  constructor(secret: string) {
    // A key of its own, so a file signature can never pass for anything else signed with the secret.
    this.key = createHmac('sha256', secret).update('lemonfizz:file-links').digest();
  }

  private sig(id: string, exp: number) {
    return createHmac('sha256', this.key).update(`${id}.${exp}`).digest('base64url');
  }

  url(id: string, now = Date.now()): string {
    const exp = (Math.floor(now / 1000 / STEP_SECONDS) + 2) * STEP_SECONDS;
    return `/files/${id}?exp=${exp}&sig=${this.sig(id, exp)}`;
  }

  /** Seconds the link stays good for, or null if it's forged or has run out. */
  check(id: string, exp: number, sig: string, now = Date.now()): number | null {
    const left = exp - Math.floor(now / 1000);
    if (left <= 0 || left > 2 * STEP_SECONDS) return null;
    return safeEqual(sig, this.sig(id, exp)) ? left : null;
  }
}
