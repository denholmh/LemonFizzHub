import type { AgreementDto, MyRenewalDto } from './agreements';
import type { AnnouncementDto } from './announcements';
import { coverShiftWords, describeCover } from './cover';
import { type BusinessDocumentDto, documentName } from './documents';
import { DEFAULT_TIMEZONE } from './domain';
import type { MyFormDto } from './forms';
import type { CoverListDto, MyAvailabilityRequestDto, ShiftDto } from './rostering';
import type { MyTaskDto } from './tasks';
import { taskProgressWords } from './tasks';
import { dayLabel, timeRangeLabel, zonedToUtc } from './time';

/** Where a to-do item leads: the apps turn this into a screen. */
export type TodoKind =
  | 'shifts'
  | 'cover'
  | 'availability'
  | 'renewal'
  | 'sign'
  | 'document'
  | 'form'
  | 'task'
  | 'announcement';

export interface TodoItem {
  key: string;
  kind: TodoKind;
  /** The form, task, announcement or cover request; null for the shifts item. */
  id: string | null;
  title: string;
  detail: string;
  dueAt: string | null;
  /** Due within two days. */
  urgent: boolean;
}

const SOON_MS = 48 * 60 * 60 * 1000;

/**
 * Everything waiting on the person, most pressing first: new shifts to confirm, cover they've been
 * asked to give, availability to check, forms to fill in, tasks to finish and announcements to
 * confirm. Built from what the
 * apps already load, so the web and the phone show the same list.
 */
export function buildTodo(
  sources: {
    shifts?: ShiftDto[];
    cover?: CoverListDto;
    forms?: MyFormDto[];
    tasks?: MyTaskDto[];
    announcements?: AnnouncementDto[];
    availability?: MyAvailabilityRequestDto[];
    renewals?: MyRenewalDto[];
    /** Agreements waiting for the person's business to sign. */
    toSign?: AgreementDto[];
    /** The business's insurance, licences and certificates: those running out need replacing. */
    documents?: BusinessDocumentDto[];
  },
  now = Date.now(),
): TodoItem[] {
  const items: TodoItem[] = [];
  const soon = (iso: string | null) => iso !== null && Date.parse(iso) - now < SOON_MS;

  const unconfirmed = (sources.shifts ?? []).filter(
    (s) => Date.parse(s.endsAt) > now && s.assignee && !s.assignee.acknowledgedAt,
  );
  const first = unconfirmed[0];
  if (first) {
    items.push({
      key: 'shifts',
      kind: 'shifts',
      id: null,
      title: unconfirmed.length === 1 ? 'Confirm your new shift' : `Confirm ${unconfirmed.length} new shifts`,
      detail: `${unconfirmed.length === 1 ? '' : 'First: '}${dayLabel(first.date)}, ${timeRangeLabel(first.start, first.end)}${first.shop ? ` at ${first.shop.name}` : ''}`,
      dueAt: first.startsAt,
      urgent: soon(first.startsAt),
    });
  }

  for (const r of sources.cover?.forMe ?? []) {
    items.push({
      key: `cover:${r.id}`,
      kind: 'cover',
      id: r.id,
      title: `${r.requester.name.split(' ')[0]} needs an answer`,
      detail: describeCover(r, 'target') || coverShiftWords(r.shift),
      dueAt: r.deadline,
      urgent: soon(r.deadline),
    });
  }

  for (const r of sources.availability ?? []) {
    const dueAt = zonedToUtc(r.dueOn, '23:59', DEFAULT_TIMEZONE).toISOString();
    items.push({
      key: `availability:${r.id}`,
      kind: 'availability',
      id: r.id,
      title: `Check your availability for ${r.shop.name}`,
      detail: "Save it, even if nothing's changed, so they know you've checked",
      dueAt,
      urgent: soon(dueAt),
    });
  }

  for (const r of sources.renewals ?? []) {
    const waiting = r.agreements.filter((a) => !a.answer).length;
    if (waiting === 0) continue;
    const dueAt = zonedToUtc(r.deadline, '23:59', DEFAULT_TIMEZONE).toISOString();
    items.push({
      key: `renewal:${r.block.id}`,
      kind: 'renewal',
      id: r.block.id,
      title: `Staying at ${r.shop.name} next block?`,
      detail: `Stay, leave or change${waiting > 1 ? `, for ${waiting} agreements` : ''}. If we don't hear, you stay.`,
      dueAt,
      urgent: soon(dueAt),
    });
  }

  for (const a of sources.toSign ?? []) {
    items.push({
      key: `sign:${a.id}`,
      kind: 'sign',
      id: a.id,
      title: `Sign your ${a.type.name} agreement`,
      detail: `${a.business.name} at ${a.shop.name}${a.space ? `, ${a.space.name}` : ''}. Read it, then sign in the app.`,
      dueAt: null,
      urgent: false,
    });
  }

  for (const d of sources.documents ?? []) {
    if (d.status !== 'expiring' && d.status !== 'expired') continue;
    const dueAt = d.expiresOn ? zonedToUtc(d.expiresOn, '23:59', DEFAULT_TIMEZONE).toISOString() : null;
    items.push({
      key: `document:${d.id}`,
      kind: 'document',
      id: d.id,
      title: `Upload your new ${documentName(d).toLowerCase()}`,
      detail: `${d.status === 'expired' ? 'It has run out' : 'It runs out soon'}. For ${d.business.name}.`,
      dueAt,
      urgent: d.status === 'expired' || soon(dueAt),
    });
  }

  for (const f of sources.forms ?? []) {
    if (!f.open || f.submittedAt) continue;
    items.push({
      key: `form:${f.id}`,
      kind: 'form',
      id: f.id,
      title: f.title,
      detail: f.business ? `Form for ${f.business.name}` : 'Form to fill in',
      dueAt: f.closesAt,
      urgent: soon(f.closesAt),
    });
  }

  for (const t of sources.tasks ?? []) {
    if (t.completedAt) continue;
    const progress = taskProgressWords(t);
    items.push({
      key: `task:${t.id}`,
      kind: 'task',
      id: t.id,
      title: t.title,
      detail: [t.business ? `For ${t.business.name}` : 'Task', progress || null].filter(Boolean).join(' · '),
      dueAt: t.dueAt,
      urgent: soon(t.dueAt),
    });
  }

  for (const a of sources.announcements ?? []) {
    if (!a.requiresAck || a.acknowledgedAt) continue;
    items.push({
      key: `announcement:${a.id}`,
      kind: 'announcement',
      id: a.id,
      title: a.title,
      detail: "Confirm you've read it",
      dueAt: null,
      urgent: false,
    });
  }

  // Urgent first, then by when they're due (undated last), keeping the order above for ties.
  return items
    .map((item, i) => ({ item, i }))
    .sort(
      (x, y) =>
        Number(y.item.urgent) - Number(x.item.urgent) ||
        (x.item.dueAt ?? '9999').localeCompare(y.item.dueAt ?? '9999') ||
        x.i - y.i,
    )
    .map(({ item }) => item);
}
