import { z } from 'zod';
import type { NamedRef } from './rostering';
import { DATE_RE } from './time';

/**
 * Someone applying to join the collective, from the public form (or the website posting to it).
 * An admin accepts it, which sets the business up, or declines it.
 */
export const APPLICATION_STATUSES = ['new', 'waiting', 'accepted', 'declined'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

export const applicationSchema = z.object({
  businessName: z.string().trim().min(2, 'Tell us your business name').max(120),
  craft: text(120),
  contactName: z.string().trim().min(2, 'Tell us your name').max(120),
  email: z.email('Check your email address').max(200),
  phone: text(40),
  shopIds: z.array(z.uuid()).max(10).default([]),
  agreementTypeId: z
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
  startsOn: z
    .string()
    .regex(DATE_RE)
    .nullish()
    .transform((v) => v ?? null),
  links: text(500),
  message: text(2000),
  /** Left empty by people; bots fill it in. */
  website: z.string().max(200).optional(),
});
export type ApplicationRequest = z.input<typeof applicationSchema>;

/** What the public form offers: open shops and the kinds of agreement, by name only. */
export interface ApplyOptionsDto {
  shops: NamedRef[];
  agreementTypes: NamedRef[];
}

export interface ApplicationDto {
  id: string;
  status: ApplicationStatus;
  businessName: string;
  craft: string | null;
  contactName: string;
  email: string;
  phone: string | null;
  shops: NamedRef[];
  agreementType: NamedRef | null;
  startsOn: string | null;
  links: string | null;
  message: string | null;
  createdAt: string;
  /** Once accepted: the business it became. */
  business: NamedRef | null;
  decidedBy: NamedRef | null;
  decidedAt: string | null;
}

export const acceptApplicationSchema = z.object({
  name: z.string().trim().min(1).max(120),
  craft: text(120),
  shopIds: z.array(z.uuid()).max(10),
  contactName: z.string().trim().min(1).max(120),
  email: z.email().max(200),
  /** A draft agreement to start from; left out for none. */
  agreement: z
    .object({
      shopId: z.uuid(),
      typeId: z.uuid(),
      spaceId: z
        .uuid()
        .nullish()
        .transform((v) => v ?? null),
      startsOn: z.string().regex(DATE_RE),
      askToSign: z.boolean().default(true),
    })
    .nullish()
    .transform((v) => v ?? null),
});
export type AcceptApplicationRequest = z.input<typeof acceptApplicationSchema>;

export const declineApplicationSchema = z.object({
  /** Emailed to the applicant when given. */
  message: text(2000),
});
export type DeclineApplicationRequest = z.input<typeof declineApplicationSchema>;

/** What accepting did, step by step, so an admin can finish anything that didn't go through. */
export interface AcceptResultDto {
  application: ApplicationDto;
  business: NamedRef;
  steps: { step: string; ok: boolean; message: string | null }[];
}
