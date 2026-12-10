import { DEFAULT_TIMEZONE, type ShiftDto, shiftPlace } from '@lemonfizz/shared';

/** iCalendar (RFC 5545) for a person's shifts, as served to subscribed calendar apps. */

const CRLF = '\r\n';

/** Escapes a TEXT value (RFC 5545 §3.3.11). */
export function escapeText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Folds a content line at 75 octets (§3.1) without splitting a character. */
export function fold(line: string): string {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const parts: string[] = [];
  let current = '';
  let size = 0;
  // Continuation lines begin with a space, which counts towards their 75 octets.
  let limit = 75;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (size + n > limit) {
      parts.push(current);
      current = ch;
      size = n;
      limit = 74;
    } else {
      current += ch;
      size += n;
    }
  }
  parts.push(current);
  return parts.join(`${CRLF} `);
}

/** 20261214T223000Z */
export const utcStamp = (instant: Date | string) =>
  new Date(instant)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

export function shiftsCalendar({
  name,
  shifts,
  shiftsUrl,
  now = new Date(),
}: {
  name: string;
  shifts: ShiftDto[];
  /** Where people acknowledge shifts or ask for cover. */
  shiftsUrl: string;
  now?: Date;
}): string {
  const stamp = utcStamp(now);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Lemon Fizz Collective//Lemon Fizz Hub//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(name)}`,
    `X-WR-TIMEZONE:${DEFAULT_TIMEZONE}`,
    // Asks apps to check hourly; Google decides for itself and may take longer.
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];
  for (const s of shifts) {
    const place = shiftPlace(s);
    const description = [
      s.assignee?.business ? `For ${s.assignee.business.name}` : null,
      s.notes,
      `Acknowledge it or ask for cover in Lemon Fizz Hub: ${shiftsUrl}`,
    ]
      .filter(Boolean)
      .join('\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${s.id}@lemonfizzhub`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${utcStamp(s.startsAt)}`,
      `DTEND:${utcStamp(s.endsAt)}`,
      `SUMMARY:${escapeText(`Shift at ${place}`)}`,
      `LOCATION:${escapeText(s.shop?.name ?? s.roster.name)}`,
      `DESCRIPTION:${escapeText(description)}`,
      `URL:${shiftsUrl}`,
      'STATUS:CONFIRMED',
      'TRANSP:OPAQUE',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join(CRLF)}${CRLF}`;
}
