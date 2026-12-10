import { z } from 'zod';

/**
 * Importing people and businesses from a spreadsheet, e.g. a Connecteam user export saved as CSV.
 * The apps read the file, guess which column is which, and let the admin correct it; the API
 * previews exactly what would happen, then does it.
 */

/** Reads CSV (or semicolon- or tab-separated) text into rows of cells. Handles quotes and new lines in cells. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const delimiter =
    ([',', ';', '\t'] as const).map((d) => ({ d, n: firstLine.split(d).length })).sort((a, b) => b.n - a.n)[0]
      ?.d ?? ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

export const IMPORT_FIELDS = [
  'name',
  'firstName',
  'lastName',
  'email',
  'phone',
  'business',
  'shops',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  name: 'Full name',
  firstName: 'First name',
  lastName: 'Last name',
  email: 'Email',
  phone: 'Phone',
  business: 'Business',
  shops: 'Shops',
};

/** Which column holds each field; null when the sheet doesn't have it. */
export type ImportMapping = Record<ImportField, number | null>;

const HINTS: Record<ImportField, RegExp> = {
  name: /^(full ?name|name|display ?name|user ?name|vendor ?name|person)$/i,
  firstName: /^(first ?name|given ?name|first)$/i,
  lastName: /^(last ?name|surname|family ?name|last)$/i,
  email: /e-?mail/i,
  phone: /(phone|mobile|cell)/i,
  business: /(business|company|brand|trading ?name|vendor ?business|department|team)/i,
  shops: /(shop|store|location|branch|site|group)/i,
};

/** Guesses the columns from the header row. */
export function guessMapping(header: string[]): ImportMapping {
  const used = new Set<number>();
  const out = Object.fromEntries(IMPORT_FIELDS.map((f) => [f, null])) as ImportMapping;
  for (const field of IMPORT_FIELDS) {
    const i = header.findIndex((h, idx) => !used.has(idx) && HINTS[field].test(h.trim()));
    if (i >= 0) {
      out[field] = i;
      used.add(i);
    }
  }
  // A full name wins over first and last; otherwise keep both halves.
  if (out.name !== null) {
    out.firstName = null;
    out.lastName = null;
  }
  return out;
}

export const importRowSchema = z.object({
  /** The line in the sheet, counting the header as line 1. */
  line: z.number().int().min(1),
  name: z.string().trim().max(120).default(''),
  email: z.string().trim().max(254).default(''),
  phone: z.string().trim().max(40).default(''),
  business: z.string().trim().max(120).default(''),
  shops: z.array(z.string().trim().max(120)).max(20).default([]),
});
export type ImportRow = z.input<typeof importRowSchema>;

/** Turns sheet rows into import rows using the mapping. The first row is the header. */
export function rowsFromSheet(table: string[][], mapping: ImportMapping): ImportRow[] {
  const at = (row: string[], i: number | null) => (i === null ? '' : (row[i] ?? '').trim());
  return table.slice(1).map((row, i) => {
    const name =
      mapping.name !== null
        ? at(row, mapping.name)
        : [at(row, mapping.firstName), at(row, mapping.lastName)].filter(Boolean).join(' ');
    return {
      line: i + 2,
      name,
      email: at(row, mapping.email),
      phone: at(row, mapping.phone),
      business: at(row, mapping.business),
      shops: at(row, mapping.shops)
        .split(/[,;|/]/)
        .map((s) => s.trim())
        .filter(Boolean),
    };
  });
}

export const importPeopleSchema = z.object({
  rows: z.array(importRowSchema).min(1, 'The sheet has no rows').max(2000, 'Up to 2,000 rows at a time'),
  /** Email new logins a sign-in link straight away. */
  sendInvites: z.boolean().default(false),
  /** Work out what would happen without changing anything. */
  dryRun: z.boolean().default(true),
});
export type ImportPeopleRequest = z.input<typeof importPeopleSchema>;

export interface ImportRowResultDto {
  line: number;
  name: string;
  email: string;
  business: string | null;
  shops: string[];
  /** new: a login is made. existing: someone already signs in with that email. skipped: see problems. */
  login: 'new' | 'existing' | 'skipped';
  /** Whether the business is new, already here, or not given. */
  businessStatus: 'new' | 'existing' | null;
  problems: string[];
}

export interface ImportResultDto {
  dryRun: boolean;
  rows: ImportRowResultDto[];
  counts: {
    newLogins: number;
    existingLogins: number;
    newBusinesses: number;
    shopLinks: number;
    skipped: number;
  };
}
