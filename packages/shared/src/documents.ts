import { z } from 'zod';
import type { AttachmentDto } from './files';
import type { NamedRef } from './rostering';
import { addDays, DATE_RE, dayLabel } from './time';

/**
 * A business's own documents that run out: public liability insurance, licences and permits,
 * certificates. Kept with an expiry date so the business and Lemon Fizz are reminded in time.
 */
export const BUSINESS_DOCUMENT_KINDS = ['insurance', 'licence', 'certificate', 'other'] as const;
export type BusinessDocumentKind = (typeof BUSINESS_DOCUMENT_KINDS)[number];
export const BUSINESS_DOCUMENT_LABELS: Record<BusinessDocumentKind, string> = {
  insurance: 'Public liability insurance',
  licence: 'Licence or permit',
  certificate: 'Certificate',
  other: 'Other document',
};

/** Reminders start this many days before a document runs out. */
export const DOCUMENT_WARNING_DAYS = 30;

export const DOCUMENT_STATUSES = ['no_expiry', 'current', 'expiring', 'expired'] as const;
export type DocumentStatus = (typeof DOCUMENT_STATUSES)[number];

export function documentStatus(expiresOn: string | null, today: string): DocumentStatus {
  if (!expiresOn) return 'no_expiry';
  if (expiresOn < today) return 'expired';
  if (expiresOn <= addDays(today, DOCUMENT_WARNING_DAYS)) return 'expiring';
  return 'current';
}

/** "Expires Sat 3 Jan", "Expired Fri 2 Jan", "No expiry date". */
export function documentExpiryWords(d: { expiresOn: string | null; status: DocumentStatus }): string {
  if (!d.expiresOn) return 'No expiry date';
  return `${d.status === 'expired' ? 'Expired' : 'Expires'} ${dayLabel(d.expiresOn)}`;
}

/** "Public liability insurance", or its own title when it has one. */
export const documentName = (d: { kind: BusinessDocumentKind; title: string | null }) =>
  d.title || BUSINESS_DOCUMENT_LABELS[d.kind];

export interface BusinessDocumentDto {
  id: string;
  business: NamedRef;
  kind: BusinessDocumentKind;
  title: string | null;
  expiresOn: string | null;
  status: DocumentStatus;
  files: AttachmentDto[];
  uploadedBy: NamedRef | null;
  updatedAt: string;
}

export const businessDocumentSchema = z.object({
  kind: z.enum(BUSINESS_DOCUMENT_KINDS),
  title: z
    .string()
    .trim()
    .max(120)
    .nullish()
    .transform((v) => v || null),
  expiresOn: z
    .string()
    .regex(DATE_RE, 'Use a date like 2027-01-31')
    .nullish()
    .transform((v) => v ?? null),
  /** The document itself, uploaded with POST /files. */
  attachmentIds: z.array(z.uuid()).min(1, 'Add the document itself').max(5),
});
export type BusinessDocumentRequest = z.input<typeof businessDocumentSchema>;
