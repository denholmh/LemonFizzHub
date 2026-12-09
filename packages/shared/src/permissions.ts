/**
 * Admin permission catalogue.
 *
 * The owner (users.is_owner) can do everything. Every other admin gets permissions through
 * admin roles that the owner defines (e.g. "Roster coordinator", "Communications"), and each
 * role assignment can be limited to specific shops. `scoped: true` permissions honour that
 * shop limit; unscoped ones are org-wide by nature.
 *
 * Adding a permission is a code change (new capability); creating roles and assigning them
 * is data the owner manages in the app.
 */
export const PERMISSIONS = {
  // People and businesses
  'people.manage': { group: 'People', scoped: true, label: 'Add and edit businesses and vendor logins' },
  'people.view_confidential': {
    group: 'People',
    scoped: true,
    label: 'See confidential vendor records (agreements, private admin notes, documents)',
  },
  'finance.view': {
    group: 'People',
    scoped: true,
    label: 'See financial information (rent, charges, payments)',
  },
  'agreements.manage': { group: 'People', scoped: true, label: 'Create and change space agreements' },

  // Rostering
  'roster.view': { group: 'Rostering', scoped: true, label: 'See full rosters and vendor availability' },
  'roster.manage': { group: 'Rostering', scoped: true, label: 'Build, edit and publish rosters' },
  'roster.assign_override': {
    group: 'Rostering',
    scoped: true,
    label: 'Override conflicts and remove vendors from allocated shifts',
  },
  'swaps.approve': { group: 'Rostering', scoped: true, label: 'Approve shift swaps and cover arrangements' },
  'hours.manage': {
    group: 'Rostering',
    scoped: true,
    label: 'Adjust required hours and which shop a shift counts towards',
  },

  // Communication
  'announcements.publish': { group: 'Communication', scoped: true, label: 'Publish announcements' },
  'chat.participate': {
    group: 'Communication',
    scoped: true,
    label: 'Be included in location chats and business/admin chats',
  },
  'chat.manage': {
    group: 'Communication',
    scoped: true,
    label: 'Create group chats and manage chat members',
  },
  'knowledge.manage': { group: 'Communication', scoped: false, label: 'Edit the Knowledge Hub' },
  'forms.manage': { group: 'Communication', scoped: false, label: 'Create forms, tasks and checklists' },

  // Administration
  'settings.manage': {
    group: 'Administration',
    scoped: false,
    label: 'Manage shops, rosters, blocks, agreement types and groups',
  },
  'admins.manage': {
    group: 'Administration',
    scoped: false,
    label: 'Add and remove admins and set their permissions',
  },
  'data.export': { group: 'Administration', scoped: false, label: 'Export data' },
} as const satisfies Record<string, { group: string; scoped: boolean; label: string }>;

export type Permission = keyof typeof PERMISSIONS;
export const PERMISSION_KEYS = Object.keys(PERMISSIONS) as Permission[];

/** Where a permission applies: every shop, or a list of shop ids. Absent = not granted. */
export type PermissionScope = 'all' | string[];
export type EffectivePermissions = Partial<Record<Permission, PermissionScope>>;

export function hasPermission(
  effective: EffectivePermissions,
  isOwner: boolean,
  permission: Permission,
  shopId?: string | null,
): boolean {
  if (isOwner) return true;
  const scope = effective[permission];
  if (!scope) return false;
  if (scope === 'all') return true;
  if (shopId === undefined) return scope.length > 0;
  if (shopId === null) return false;
  return scope.includes(shopId);
}
