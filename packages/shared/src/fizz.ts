import { z } from 'zod';
import type { AvailabilityFit } from './rostering';

/**
 * Fizz: the in-app assistant for vendors. It answers from what the person can already see in the
 * app, and anything that changes something comes back as a proposal they confirm with a button.
 * Conversations aren't stored: the app sends the recent turns with each message.
 */

export const FIZZ_ROLES = ['user', 'assistant'] as const;
export type FizzRole = (typeof FIZZ_ROLES)[number];

export interface FizzMessage {
  role: FizzRole;
  text: string;
}

export const fizzRequestSchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(FIZZ_ROLES), text: z.string().trim().min(1).max(4000) }))
    .min(1)
    .max(20)
    .refine((m) => m[m.length - 1]?.role === 'user', { message: 'The last message must be yours' }),
});
export type FizzRequest = z.input<typeof fizzRequestSchema>;

/** Something Fizz suggests doing; nothing happens until the person taps to confirm. */
export type FizzActionDto =
  | { kind: 'block_out'; label: string; dates: string[]; note: string | null }
  | { kind: 'claim'; label: string; shiftId: string }
  | { kind: 'cant_work'; label: string; shiftId: string };

/** Details shown on screen, not sent to the AI: other people's names stay in the app. */
export type FizzCardDto = {
  kind: 'cover_options';
  shift: string;
  people: { name: string; businesses: string[]; fit: AvailabilityFit }[];
};

export interface FizzReplyDto {
  text: string;
  actions: FizzActionDto[];
  cards: FizzCardDto[];
}

export const blockOutSchema = z.object({
  dates: z
    .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
    .min(1)
    .max(60),
  note: z
    .string()
    .trim()
    .max(200)
    .nullish()
    .transform((v) => v || null),
});
export type BlockOutRequest = z.input<typeof blockOutSchema>;

/** Starting points shown before the first message. */
export const FIZZ_SUGGESTIONS = [
  "When's my next shift?",
  'How are my hours this block?',
  'What do I need to do?',
  'Are there any open shifts I could take?',
];
