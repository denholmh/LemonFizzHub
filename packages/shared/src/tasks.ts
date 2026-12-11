import { z } from 'zod';
import type { AudienceDto } from './announcements';
import { audienceTargetSchema, RESPONDER_KINDS, type ResponderKind } from './forms';
import type { NamedRef } from './rostering';

/** One step of a checklist. The id stays when the task is edited, so ticks stay put. */
export const taskItemSchema = z.object({
  id: z.string().regex(/^[a-z0-9]{6,24}$/, 'Bad item id'),
  label: z.string().trim().min(1, 'Every step needs wording').max(200),
});
export type TaskItem = z.output<typeof taskItemSchema>;

const details = {
  title: z.string().trim().min(1, 'Give the task a title').max(120),
  description: z
    .string()
    .trim()
    .max(2000)
    .nullish()
    .transform((v) => v || null),
  /** A checklist; leave empty for a task that's simply done or not. */
  items: z.array(taskItemSchema).max(30).default([]),
  dueAt: z.iso
    .datetime()
    .nullish()
    .transform((v) => v ?? null),
};

const uniqueItems = (t: { items: TaskItem[] }, ctx: z.RefinementCtx) => {
  if (new Set(t.items.map((i) => i.id)).size !== t.items.length) {
    ctx.addIssue({ code: 'custom', path: ['items'], message: 'Two steps share an id' });
  }
};

/** A new task, sent straight away. */
export const taskSchema = z
  .object({
    ...details,
    audience: z.array(audienceTargetSchema).min(1, 'Choose who it goes to').max(100),
    /** person: everyone does it. business: done once per business, by any of its logins. */
    responder: z.enum(RESPONDER_KINDS).default('person'),
    /** Also give it to people (or businesses) who join the audience later: onboarding. */
    autoAdd: z.boolean().default(false),
    /** With autoAdd: only those who join from now, not those already in the audience. */
    newcomersOnly: z.boolean().default(false),
  })
  .superRefine((t, ctx) => {
    uniqueItems(t, ctx);
    for (const [i, a] of t.audience.entries()) {
      if ((a.kind === 'everyone') !== (a.id === null)) {
        ctx.addIssue({ code: 'custom', path: ['audience', i], message: 'Choose who it goes to' });
      }
    }
  });
export type TaskRequest = z.input<typeof taskSchema>;

/** Changing a task after it's gone out: the words, the steps and the due date, not who it's for. */
export const updateTaskSchema = z
  .object({ ...details, autoAdd: z.boolean().optional() })
  .superRefine(uniqueItems);
export type UpdateTaskRequest = z.input<typeof updateTaskSchema>;

/** Tick or untick one step, or the whole task when it has no steps. */
export const checkTaskSchema = z.object({
  itemId: z.string().max(24).nullable().default(null),
  done: z.boolean(),
});
export type CheckTaskRequest = z.input<typeof checkTaskSchema>;

/** A task as its sender sees it. */
export interface TaskDto {
  id: string;
  title: string;
  description: string | null;
  items: TaskItem[];
  dueAt: string | null;
  responder: ResponderKind;
  audience: AudienceDto[];
  createdBy: NamedRef | null;
  createdAt: string;
  /** People or businesses it went to, and how many have finished. */
  assigned: number;
  completed: number;
  /** People (or businesses) who join the audience later get it too. */
  autoAdd: boolean;
}

export interface TaskProgressRowDto {
  /** The person, or the business for business tasks. */
  assignee: NamedRef;
  done: string[];
  completedAt: string | null;
  completedBy: NamedRef | null;
}

export interface TaskProgressDto {
  task: TaskDto;
  rows: TaskProgressRowDto[];
}

/** A task someone has to do. For business tasks, one per business they belong to. */
export interface MyTaskDto {
  /** The assignment's id: what to tick against. */
  id: string;
  taskId: string;
  title: string;
  description: string | null;
  items: TaskItem[];
  dueAt: string | null;
  business: NamedRef | null;
  done: string[];
  completedAt: string | null;
  completedBy: NamedRef | null;
}

/** "2 of 5 steps", or nothing for a task without steps. */
export function taskProgressWords(t: Pick<MyTaskDto, 'items' | 'done'>): string {
  if (t.items.length === 0) return '';
  const done = t.items.filter((i) => t.done.includes(i.id)).length;
  return `${done} of ${t.items.length} ${t.items.length === 1 ? 'step' : 'steps'}`;
}

/** Due within two days and not done. */
export function taskDueSoon(t: Pick<MyTaskDto, 'dueAt' | 'completedAt'>, now = Date.now()): boolean {
  return !t.completedAt && t.dueAt !== null && Date.parse(t.dueAt) - now < 48 * 60 * 60 * 1000;
}
