import { z } from 'zod';

/** Kinds of thing the audit log records, with words for the filter. */
export const AUDIT_ACTIONS = {
  'admin.role_created': 'Role created',
  'admin.role_changed': 'Role changed',
  'admin.role_deleted': 'Role deleted',
  'admin.access_changed': 'Admin access changed',
  'admin.person_added': 'Person added',
  'business.confidential_viewed': 'Confidential details viewed',
  'business.confidential_changed': 'Confidential details changed',
  'business.deleted': 'Business deleted',
  'business.login_added': 'Login added to a business',
  'business.login_removed': 'Login removed from a business',
  'login.changed': 'Login changed',
  'hours.required_changed': 'Required hours changed',
  'hours.credit_changed': 'Hours credited elsewhere',
  'export.hours': 'Hours exported',
  'export.form_responses': 'Form answers exported',
  'export.roster': 'Roster exported',
  'export.businesses': 'Businesses exported',
  'export.rent': 'Rent exported',
  'export.spaces': 'Bump-in and bump-out exported',
  'agreement.created': 'Agreement added',
  'agreement.changed': 'Agreement changed',
  'agreement.deleted': 'Draft agreement deleted',
  'agreement.signature_requested': 'Asked to sign an agreement',
  'agreement.signed': 'Agreement signed',
  'rent.uplift_changed': 'Rent uplift changed',
  'rent.changed': 'Rent or payment recorded',
  'document.changed': 'Business document added or changed',
  'document.deleted': 'Business document removed',
  'application.accepted': 'Application accepted',
  'application.declined': 'Application declined',
  'import.people': 'People imported',
} as const;
export type AuditAction = keyof typeof AUDIT_ACTIONS;

export interface AuditEventDto {
  id: string;
  at: string;
  actor: { id: string | null; name: string };
  action: string;
  /** Words for the action, or the action itself if it's new to this version. */
  actionLabel: string;
  target: { type: string; id: string | null; name: string | null } | null;
  summary: string;
}

export interface AuditPageDto {
  events: AuditEventDto[];
  /** Pass as `before` for older events; null at the start of the log. Ids are time-ordered. */
  nextBefore: string | null;
}

export const auditQuerySchema = z.object({
  before: z.uuid().optional(),
  action: z.string().max(60).optional(),
  actorId: z.uuid().optional(),
  targetId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type AuditQuery = {
  before?: string;
  action?: string;
  actorId?: string;
  targetId?: string;
  limit?: number;
};

export const auditActionLabel = (action: string) =>
  (AUDIT_ACTIONS as Record<string, string>)[action] ?? action;
