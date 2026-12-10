import { z } from 'zod';
import type { AttachmentDto } from './files';
import type { NamedRef } from './rostering';

/** Who an announcement goes to. Several targets add up; nobody gets it twice. */
export const AUDIENCE_KINDS = ['everyone', 'shop', 'group', 'business', 'person'] as const;
export type AudienceKind = (typeof AUDIENCE_KINDS)[number];

export const AUDIENCE_LABELS: Record<AudienceKind, string> = {
  everyone: 'Everyone',
  shop: 'Everyone at a shop',
  group: 'A group',
  business: 'A business',
  person: 'One person',
};

export interface AudienceDto {
  kind: AudienceKind;
  /** The shop, group, business or person; null for everyone. */
  target: NamedRef | null;
}

/** An announcement as someone who received it sees it. */
export interface AnnouncementDto {
  id: string;
  title: string;
  body: string;
  author: NamedRef | null;
  publishedAt: string;
  expiresAt: string | null;
  requiresAck: boolean;
  pinned: boolean;
  readAt: string | null;
  acknowledgedAt: string | null;
  attachments: AttachmentDto[];
}

/** draft: not sent. scheduled: sends at publishAt. sent: delivered. */
export type AnnouncementState = 'draft' | 'scheduled' | 'sent';

/** An announcement as a publisher sees it, with how it's landed. */
export interface SentAnnouncementDto {
  id: string;
  title: string;
  body: string;
  author: NamedRef | null;
  state: AnnouncementState;
  publishAt: string | null;
  expiresAt: string | null;
  requiresAck: boolean;
  pinned: boolean;
  audience: AudienceDto[];
  recipients: number;
  read: number;
  acknowledged: number;
  /** The viewer may change or delete it: they can publish to all of its audience. */
  canEdit: boolean;
  createdAt: string;
  attachments: AttachmentDto[];
}

export interface ReceiptDto {
  user: NamedRef;
  readAt: string | null;
  acknowledgedAt: string | null;
}

export const announcementSchema = z
  .object({
    title: z.string().trim().min(1, 'Give it a title').max(120),
    body: z.string().trim().min(1, 'Write the announcement').max(5000),
    audience: z
      .array(
        z.object({
          kind: z.enum(AUDIENCE_KINDS),
          id: z
            .uuid()
            .nullish()
            .transform((v) => v ?? null),
        }),
      )
      .min(1, 'Choose who it goes to')
      .max(50),
    requiresAck: z.boolean().default(false),
    pinned: z.boolean().default(false),
    /** Pictures and documents, uploaded with POST /files first. The full list, in order. */
    attachmentIds: z.array(z.uuid()).max(10, 'Up to 10 files').default([]),
    /** draft: save without sending. now: send straight away. scheduled: send at publishAt. */
    send: z.enum(['draft', 'now', 'scheduled']),
    publishAt: z.iso
      .datetime()
      .nullish()
      .transform((v) => v ?? null),
    expiresAt: z.iso
      .datetime()
      .nullish()
      .transform((v) => v ?? null),
  })
  .refine((a) => a.audience.every((t) => (t.kind === 'everyone') === !t.id), {
    message: 'Choose the shop, group, business or person',
    path: ['audience'],
  })
  .refine((a) => a.send !== 'scheduled' || (a.publishAt && Date.parse(a.publishAt) > Date.now()), {
    message: 'Choose a time in the future to send it',
    path: ['publishAt'],
  })
  .refine(
    (a) => !a.expiresAt || Date.parse(a.expiresAt) > Date.parse(a.publishAt ?? new Date().toISOString()),
    {
      message: 'It has to expire after it is sent',
      path: ['expiresAt'],
    },
  );
export type AnnouncementRequest = z.input<typeof announcementSchema>;
