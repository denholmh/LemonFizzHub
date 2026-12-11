import { z } from 'zod';
import { AUDIENCE_KINDS, AUDIENCE_LABELS } from './announcements';
import type { NamedRef } from './rostering';

// ─── Questions ───────────────────────────────────────────────────────────────

export const QUESTION_KINDS = [
  'short_text',
  'long_text',
  'number',
  'date',
  'yes_no',
  'choice',
  'choices',
] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

export const QUESTION_KIND_LABELS: Record<QuestionKind, string> = {
  short_text: 'Short answer',
  long_text: 'Paragraph',
  number: 'Number',
  date: 'Date',
  yes_no: 'Yes or no',
  choice: 'One choice',
  choices: 'Several choices',
};

const hasOptions = (kind: QuestionKind) => kind === 'choice' || kind === 'choices';

export const questionSchema = z
  .object({
    /** Kept when a question is edited, so answers stay matched to it. Made by the client. */
    id: z.string().regex(/^[a-z0-9]{6,24}$/, 'Bad question id'),
    kind: z.enum(QUESTION_KINDS),
    label: z.string().trim().min(1, 'Every question needs wording').max(200),
    help: z
      .string()
      .trim()
      .max(300)
      .nullish()
      .transform((v) => v || null),
    required: z.boolean().default(false),
    options: z.array(z.string().trim().min(1, 'Options need wording').max(100)).max(20).default([]),
  })
  .superRefine((q, ctx) => {
    if (hasOptions(q.kind) && q.options.length < 2) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: `“${q.label}” needs at least two options` });
    }
    if (new Set(q.options.map((o) => o.toLowerCase())).size !== q.options.length) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: `“${q.label}” has the same option twice` });
    }
  })
  .transform((q) => (hasOptions(q.kind) ? q : { ...q, options: [] }));
export type Question = z.output<typeof questionSchema>;
export type QuestionInput = z.input<typeof questionSchema>;

/** A new question id: short, random, lower-case. */
export function newQuestionId(): string {
  let id = '';
  while (id.length < 10) id += Math.random().toString(36).slice(2);
  return id.slice(0, 10);
}

/** One answer: text, a number, a yes/no, or the chosen options. */
export type AnswerValue = string | number | boolean | string[];
export type Answers = Record<string, AnswerValue>;

const TEXT_LIMIT: Partial<Record<QuestionKind, number>> = { short_text: 500, long_text: 5000 };

/** True when an answer counts as given. */
export function isAnswered(value: AnswerValue | undefined | null): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/**
 * Checks answers against the questions: right kind, allowed options, required ones given.
 * Returns the cleaned answers (unknown questions and blanks dropped) or the problems, by question id.
 */
export function checkAnswers(
  questions: Question[],
  raw: Record<string, unknown>,
): { ok: true; answers: Answers } | { ok: false; problems: Record<string, string> } {
  const answers: Answers = {};
  const problems: Record<string, string> = {};
  for (const q of questions) {
    const value = raw[q.id];
    const blank =
      value === undefined ||
      value === null ||
      (typeof value === 'string' && value.trim() === '') ||
      (Array.isArray(value) && value.length === 0);
    if (blank) {
      if (q.required) problems[q.id] = 'Please answer this';
      continue;
    }
    switch (q.kind) {
      case 'short_text':
      case 'long_text': {
        if (typeof value !== 'string') problems[q.id] = 'Type an answer';
        else if (value.trim().length > (TEXT_LIMIT[q.kind] ?? 500))
          problems[q.id] = 'That answer is too long';
        else answers[q.id] = value.trim();
        break;
      }
      case 'number': {
        const n =
          typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN;
        if (!Number.isFinite(n) || Math.abs(n) > 1e12) problems[q.id] = 'Enter a number';
        else answers[q.id] = n;
        break;
      }
      case 'date': {
        if (
          typeof value !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
          Number.isNaN(Date.parse(value))
        )
          problems[q.id] = 'Choose a date';
        else answers[q.id] = value;
        break;
      }
      case 'yes_no': {
        if (typeof value !== 'boolean') problems[q.id] = 'Choose yes or no';
        else answers[q.id] = value;
        break;
      }
      case 'choice': {
        if (typeof value !== 'string' || !q.options.includes(value))
          problems[q.id] = 'Choose one of the options';
        else answers[q.id] = value;
        break;
      }
      case 'choices': {
        const picked = Array.isArray(value) ? [...new Set(value)] : [];
        if (picked.length === 0 || picked.some((v) => typeof v !== 'string' || !q.options.includes(v)))
          problems[q.id] = 'Choose from the options';
        // Keep the options' own order.
        else answers[q.id] = q.options.filter((o) => picked.includes(o));
        break;
      }
    }
  }
  return Object.keys(problems).length ? { ok: false, problems } : { ok: true, answers };
}

/** An answer as words, for lists and exports. */
export function answerText(q: Pick<Question, 'kind'>, value: AnswerValue | undefined): string {
  if (value === undefined || value === null) return '';
  if (q.kind === 'yes_no') return value === true ? 'Yes' : value === false ? 'No' : String(value);
  if (Array.isArray(value)) return value.join('; ');
  return String(value);
}

// ─── Forms (templates) ───────────────────────────────────────────────────────

export const formSchema = z
  .object({
    title: z.string().trim().min(1, 'Give the form a title').max(120),
    description: z
      .string()
      .trim()
      .max(2000)
      .nullish()
      .transform((v) => v || null),
    questions: z.array(questionSchema).min(1, 'Add at least one question').max(50),
  })
  .superRefine((f, ctx) => {
    if (new Set(f.questions.map((q) => q.id)).size !== f.questions.length) {
      ctx.addIssue({ code: 'custom', path: ['questions'], message: 'Two questions share an id' });
    }
  });
export type FormRequest = z.input<typeof formSchema>;

export interface FormDto {
  id: string;
  title: string;
  description: string | null;
  questions: Question[];
  updatedAt: string;
  updatedBy: NamedRef | null;
  /** Times it has been sent. */
  sends: number;
}

// ─── Sending a form ──────────────────────────────────────────────────────────

/** person: everyone answers for themselves. business: one answer per business, by any of its logins. */
export const RESPONDER_KINDS = ['person', 'business'] as const;
export type ResponderKind = (typeof RESPONDER_KINDS)[number];

/**
 * Who forms and tasks go to: the announcement audiences, plus businesses holding an agreement of a
 * type (at one shop, or any), so onboarding can follow the agreement.
 */
export const TARGET_KINDS = [...AUDIENCE_KINDS, 'agreement_type'] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];
export const TARGET_LABELS: Record<TargetKind, string> = {
  ...AUDIENCE_LABELS,
  agreement_type: 'Businesses with an agreement',
};

/** A saved target with names: "Shelf agreements at Blackwood". */
export interface TargetDto {
  kind: TargetKind;
  /** The shop, group, business, person or agreement type; null for everyone. */
  target: NamedRef | null;
  /** For agreement types: only agreements at this shop. */
  shop: NamedRef | null;
}

export const audienceTargetSchema = z
  .object({
    kind: z.enum(TARGET_KINDS),
    id: z.uuid().nullable(),
    shopId: z
      .uuid()
      .nullish()
      .transform((v) => v ?? null),
  })
  .refine((t) => t.kind === 'agreement_type' || !t.shopId, {
    message: 'Only agreement types can be narrowed to a shop',
    path: ['shopId'],
  });

const optionalTime = z.iso
  .datetime()
  .nullish()
  .transform((v) => v ?? null);

export const sendFormSchema = z
  .object({
    audience: z.array(audienceTargetSchema).min(1, 'Choose who it goes to').max(100),
    responder: z.enum(RESPONDER_KINDS).default('person'),
    /** Leave out to send now. */
    opensAt: optionalTime,
    /** When answers stop being taken. */
    closesAt: optionalTime,
  })
  .superRefine((s, ctx) => {
    for (const [i, t] of s.audience.entries()) {
      if ((t.kind === 'everyone') !== (t.id === null)) {
        ctx.addIssue({ code: 'custom', path: ['audience', i], message: 'Choose who it goes to' });
      }
    }
    if (s.closesAt && s.opensAt && Date.parse(s.closesAt) <= Date.parse(s.opensAt)) {
      ctx.addIssue({ code: 'custom', path: ['closesAt'], message: 'It has to close after it opens' });
    }
  });
export type SendFormRequest = z.input<typeof sendFormSchema>;

export type FormAssignmentState = 'scheduled' | 'open' | 'closed';

/** A form that was sent, as its sender sees it. */
export interface FormAssignmentDto {
  id: string;
  formId: string | null;
  title: string;
  responder: ResponderKind;
  audience: TargetDto[];
  state: FormAssignmentState;
  opensAt: string;
  closesAt: string | null;
  sentBy: NamedRef | null;
  /** People or businesses asked. */
  expected: number;
  answered: number;
}

export interface FormResponseRowDto {
  /** The person, or the business when one answer is asked of each business. */
  responder: NamedRef;
  answers: Answers | null;
  submittedBy: NamedRef | null;
  submittedAt: string | null;
}

export interface FormResponsesDto {
  assignment: FormAssignmentDto;
  questions: Question[];
  description: string | null;
  responses: FormResponseRowDto[];
}

// ─── Answering ───────────────────────────────────────────────────────────────

/** A form someone is asked to fill in. For business forms, one per business they belong to. */
export interface MyFormDto {
  /** The response's id: what to answer against. */
  id: string;
  assignmentId: string;
  title: string;
  description: string | null;
  questions: Question[];
  /** For business forms: which business the answer is for. */
  business: NamedRef | null;
  opensAt: string;
  closesAt: string | null;
  open: boolean;
  answers: Answers | null;
  submittedBy: NamedRef | null;
  submittedAt: string | null;
}

export const answerFormSchema = z.object({
  answers: z.record(z.string(), z.unknown()),
});
export type AnswerFormRequest = z.infer<typeof answerFormSchema>;

/** "Closes Fri 12 Dec, 5:00 pm" style wording is left to the apps; this says how soon. */
export function closesSoon(closesAt: string | null, now = Date.now()): boolean {
  return closesAt !== null && Date.parse(closesAt) - now < 48 * 60 * 60 * 1000 && Date.parse(closesAt) > now;
}
