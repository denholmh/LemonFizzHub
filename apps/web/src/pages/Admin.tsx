import { ApiError } from '@lemonfizz/client';
import {
  type AdminAssignmentDto,
  type AdminDto,
  type AdminPersonDto,
  type AdminRoleDto,
  AUDIT_ACTIONS,
  PERMISSION_KEYS,
  PERMISSIONS,
  type Permission,
  type ShopSummary,
} from '@lemonfizz/shared';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Crown, Lock, Pencil, Plus, Search, ShieldCheck, Trash, UserPlus, X } from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { canManageAdmins } from '../components/Layout';
import {
  Avatar,
  Button,
  Dialog,
  EmptyState,
  IconButton,
  PageHeader,
  Spinner,
  useToast,
} from '../components/ui';
import { api } from '../lib/api';
import { plural, relative } from '../lib/format';
import { useShops } from '../lib/queries';
import { useMe } from '../lib/session';

/** Permissions that expose money, contracts or private records — called out so roles can leave them out. */
const SENSITIVE: Permission[] = [
  'finance.view',
  'people.view_confidential',
  'agreements.manage',
  'admins.manage',
];

const GROUPS = [...new Set(PERMISSION_KEYS.map((k) => PERMISSIONS[k].group))];

const errorMessage = (err: unknown, fallback: string) =>
  err instanceof ApiError ? err.body.message || fallback : fallback;

export function AdminPage() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab = requested === 'roles' || requested === 'activity' ? requested : 'people';

  if (!canManageAdmins(me)) {
    return (
      <div className="page narrow">
        <div className="card">
          <EmptyState icon={<Lock />} title="Only the owner and admin managers can see this page" />
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow="Manage"
        title="Team & access"
        description="Add admins, decide exactly what each one can do, and limit it to particular shops."
      />
      <div className="segmented" role="tablist" aria-label="Section">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'people'}
          onClick={() => setParams({}, { replace: true })}
        >
          People & access
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'roles'}
          onClick={() => setParams({ tab: 'roles' }, { replace: true })}
        >
          Roles
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'activity'}
          onClick={() => setParams({ tab: 'activity' }, { replace: true })}
        >
          Activity
        </button>
      </div>
      {tab === 'people' ? <PeopleTab /> : tab === 'roles' ? <RolesTab /> : <ActivityTab />}
    </div>
  );
}

function useAdminData() {
  const roles = useQuery({ queryKey: ['admin', 'roles'], queryFn: api.admin.roles });
  const admins = useQuery({ queryKey: ['admin', 'admins'], queryFn: api.admin.admins });
  const people = useQuery({ queryKey: ['admin', 'people'], queryFn: api.admin.people });
  const shops = useShops();
  return { roles, admins, people, shops };
}

function accessSummary(a: AdminDto | undefined, roles: AdminRoleDto[], shops: ShopSummary[]) {
  if (!a) return [];
  return a.assignments.map((as) => ({
    key: `${as.roleId}:${as.shopId}`,
    role: roles.find((r) => r.id === as.roleId)?.name ?? 'Unknown role',
    shop: as.shopId ? (shops.find((s) => s.id === as.shopId)?.name ?? 'Unknown shop') : 'All shops',
  }));
}

// ---------- People ----------

function PeopleTab() {
  const me = useMe();
  const { roles, admins, people, shops } = useAdminData();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<'admins' | 'everyone'>('admins');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<AdminPersonDto | null>(null);
  const inviteOpen = params.get('invite') === '1';

  const adminsById = useMemo(() => new Map((admins.data ?? []).map((a) => [a.user.id, a])), [admins.data]);
  const list = (people.data ?? []).filter((p) => {
    if (filter === 'admins' && !p.isAdmin) return false;
    const q = query.trim().toLowerCase();
    return !q || `${p.name} ${p.email} ${p.businesses.join(' ')}`.toLowerCase().includes(q);
  });

  if (people.isPending || roles.isPending || admins.isPending) return <Spinner />;

  return (
    <section className="stack" aria-label="People and access">
      <div className="row wrap spread">
        <div className="row wrap">
          <fieldset className="segmented" aria-label="Show">
            <button type="button" aria-pressed={filter === 'admins'} onClick={() => setFilter('admins')}>
              Admins
            </button>
            <button type="button" aria-pressed={filter === 'everyone'} onClick={() => setFilter('everyone')}>
              Everyone
            </button>
          </fieldset>
          <div className="input-icon" style={{ width: '18rem' }}>
            <Search aria-hidden />
            <label htmlFor="people-search" className="visually-hidden">
              Search people
            </label>
            <input
              id="people-search"
              className="input"
              placeholder="Search people"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
        <Button variant="primary" icon={<UserPlus />} onClick={() => setParams({ invite: '1' })}>
          Add person
        </Button>
      </div>

      {filter === 'admins' ? (
        <div className="callout">
          <ShieldCheck aria-hidden />
          <span>
            To make a vendor or staff member an admin, switch to <strong>Everyone</strong> and choose{' '}
            <strong>Edit access</strong>. Access can be limited to particular shops.
          </span>
        </div>
      ) : null}

      <div className="card table-wrap" style={{ padding: '0.25rem 0.5rem' }}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Person</th>
              <th scope="col">Business</th>
              <th scope="col">Access</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.map((p) => {
              const summary = accessSummary(adminsById.get(p.id), roles.data ?? [], shops.data ?? []);
              return (
                <tr key={p.id}>
                  <td>
                    <div className="row">
                      <Avatar name={p.name} size={2.25} />
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ display: 'block' }}>
                          {p.name}
                          {p.id === me.id ? <span className="muted"> (you)</span> : null}
                        </strong>
                        <span className="small muted">{p.email}</span>
                      </div>
                    </div>
                  </td>
                  <td className="small">{p.businesses.join(', ') || <span className="muted">Staff</span>}</td>
                  <td>
                    <div className="row wrap" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
                      {p.isOwner ? (
                        <span className="pill pill-lemon">
                          <Crown aria-hidden /> Owner · full access
                        </span>
                      ) : summary.length ? (
                        summary.map((s) => (
                          <span key={s.key} className="pill pill-leaf">
                            {s.role} · {s.shop}
                          </span>
                        ))
                      ) : (
                        <span className="small muted">No admin access</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <span
                      className={
                        p.status === 'active'
                          ? 'pill pill-leaf'
                          : p.status === 'disabled'
                            ? 'pill pill-danger'
                            : 'pill'
                      }
                    >
                      {p.status === 'active' ? 'Active' : p.status === 'invited' ? 'Invited' : 'Disabled'}
                    </span>
                    {p.lastActiveAt ? (
                      <span className="small muted" style={{ display: 'block' }}>
                        {relative(p.lastActiveAt)}
                      </span>
                    ) : null}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    {!p.isOwner && p.id !== me.id ? (
                      <Button size="sm" icon={<Pencil />} onClick={() => setEditing(p)}>
                        Edit access
                      </Button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {list.length === 0 ? <EmptyState title="No one matches" /> : null}
      </div>

      <InviteDialog
        open={inviteOpen}
        onClose={() => setParams({}, { replace: true })}
        onCreated={(person) => {
          setParams({}, { replace: true });
          setFilter('everyone');
          setEditing(person);
        }}
      />
      <AccessDialog
        person={editing}
        current={editing ? adminsById.get(editing.id) : undefined}
        roles={roles.data ?? []}
        shops={shops.data ?? []}
        onClose={() => setEditing(null)}
      />
    </section>
  );
}

function InviteDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (p: AdminPersonDto) => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [sendInvite, setSendInvite] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setEmail('');
      setPhone('');
      setSendInvite(true);
      setError(null);
    }
  }, [open]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const person = await api.admin.invite({ name, email, phone: phone.trim() || null, sendInvite });
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
      toast(sendInvite ? `Added ${person.name} and emailed a sign-in link` : `Added ${person.name}`);
      onCreated(person);
    } catch (err) {
      setError(errorMessage(err, 'Could not add that person.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add a person"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="invite-form" variant="primary" busy={busy}>
            Add person
          </Button>
        </>
      }
    >
      <form id="invite-form" className="stack" onSubmit={submit}>
        <p className="muted">
          For staff who need a login, such as a new admin. Vendors are added with their business (coming with
          vendor records).
        </p>
        <div className="field">
          <label htmlFor="invite-name">Full name</label>
          <input
            id="invite-name"
            className="input"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="invite-email">Email</label>
          <input
            id="invite-email"
            className="input"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="invite-phone">
            Mobile <span className="muted">(optional)</span>
          </label>
          <input
            id="invite-phone"
            className="input"
            type="tel"
            autoComplete="off"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
        </div>
        <label className="check">
          <input type="checkbox" checked={sendInvite} onChange={(e) => setSendInvite(e.target.checked)} />
          <span>Email them a sign-in link now</span>
        </label>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

function AccessDialog({
  person,
  current,
  roles,
  shops,
  onClose,
}: {
  person: AdminPersonDto | null;
  current: AdminDto | undefined;
  roles: AdminRoleDto[];
  shops: ShopSummary[];
  onClose: () => void;
}) {
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [rows, setRows] = useState<AdminAssignmentDto[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRows(current?.assignments ?? []);
    setError(null);
  }, [current]);

  const valid = rows.every((r) => r.roleId);
  const update = (i: number, change: Partial<AdminAssignmentDto>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...change } : r)));

  async function save(assignments: AdminAssignmentDto[]) {
    if (!person) return;
    setBusy(true);
    setError(null);
    try {
      await api.admin.setAssignments(person.id, assignments);
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
      queryClient.invalidateQueries({ queryKey: ['people'] });
      toast(assignments.length ? `Updated ${person.name}'s access` : `Removed ${person.name}'s admin access`);
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save access.'));
    } finally {
      setBusy(false);
    }
  }

  const grants = useMemo(() => {
    const perms = new Map<Permission, Set<string>>();
    for (const r of rows) {
      const role = roles.find((x) => x.id === r.roleId);
      for (const p of role?.permissions ?? []) {
        const set = perms.get(p) ?? new Set<string>();
        set.add(
          r.shopId && PERMISSIONS[p].scoped
            ? (shops.find((s) => s.id === r.shopId)?.name ?? '?')
            : 'all shops',
        );
        perms.set(p, set);
      }
    }
    return perms;
  }, [rows, roles, shops]);

  return (
    <Dialog
      wide
      open={person !== null}
      onClose={onClose}
      title={person ? `Access for ${person.name}` : 'Access'}
      footer={
        <>
          {current?.assignments.length ? (
            <Button
              variant="danger"
              style={{ marginRight: 'auto' }}
              disabled={busy}
              onClick={() => void save([])}
            >
              Remove admin access
            </Button>
          ) : null}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} disabled={!valid} onClick={() => void save(rows)}>
            Save access
          </Button>
        </>
      }
    >
      <p className="muted">
        Give {person?.name.split(' ')[0]} one or more roles. Each role can apply to every shop or just one.
      </p>
      <div className="stack" style={{ '--gap': '0.6rem' } as React.CSSProperties}>
        {rows.map((r, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place by position
          <div key={i} className="assignment">
            <div className="field">
              <label htmlFor={`role-${i}`} className="visually-hidden">
                Role
              </label>
              <select
                id={`role-${i}`}
                className="select"
                value={r.roleId}
                onChange={(e) => update(i, { roleId: e.target.value })}
              >
                <option value="">Choose a role…</option>
                {roles.map((role) => (
                  <option
                    key={role.id}
                    value={role.id}
                    disabled={!me.isOwner && role.permissions.includes('admins.manage')}
                  >
                    {role.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`shop-${i}`} className="visually-hidden">
                Where
              </label>
              <select
                id={`shop-${i}`}
                className="select"
                value={r.shopId ?? ''}
                onChange={(e) => update(i, { shopId: e.target.value || null })}
              >
                <option value="">All shops</option>
                {shops.map((s) => (
                  <option key={s.id} value={s.id}>
                    Only {s.name}
                  </option>
                ))}
              </select>
            </div>
            <IconButton
              label="Remove this role"
              onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
            >
              <X />
            </IconButton>
          </div>
        ))}
        <div>
          <Button
            size="sm"
            icon={<Plus />}
            onClick={() => setRows((rs) => [...rs, { roleId: '', shopId: null }])}
          >
            Add a role
          </Button>
        </div>
      </div>

      <div className="card" style={{ background: 'var(--surface-2)', boxShadow: 'none' }}>
        <h3 style={{ marginBottom: '0.5rem' }}>What they'll be able to do</h3>
        {grants.size === 0 ? (
          <p className="muted small">No admin access. They'll see the app like any vendor or staff member.</p>
        ) : (
          <ul
            className="stack small"
            style={{ '--gap': '0.3rem', margin: 0, paddingLeft: '1.1rem' } as React.CSSProperties}
          >
            {PERMISSION_KEYS.filter((k) => grants.has(k)).map((k) => (
              <li key={k}>
                {PERMISSIONS[k].label}
                {PERMISSIONS[k].scoped ? (
                  <span className="muted"> — {[...(grants.get(k) ?? [])].join(', ')}</span>
                ) : null}
                {SENSITIVE.includes(k) ? (
                  <span className="pill pill-fizz" style={{ marginLeft: '0.4rem' }}>
                    Sensitive
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      {!me.isOwner ? (
        <p className="hint">Only the owner can give out roles that manage other admins.</p>
      ) : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}

// ---------- Roles ----------

function RolesTab() {
  const { roles, admins } = useAdminData();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<AdminRoleDto | 'new' | null>(null);
  const [deleting, setDeleting] = useState<AdminRoleDto | null>(null);

  const usage = (roleId: string) =>
    (admins.data ?? []).filter((a) => a.assignments.some((x) => x.roleId === roleId)).length;

  async function confirmDelete() {
    if (!deleting) return;
    try {
      await api.admin.deleteRole(deleting.id);
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
      toast(`Deleted "${deleting.name}"`);
    } catch (err) {
      toast(errorMessage(err, 'Could not delete the role'), 'error');
    }
    setDeleting(null);
  }

  if (roles.isPending) return <Spinner />;

  return (
    <section className="stack" aria-label="Roles">
      <div className="row wrap spread">
        <p className="muted" style={{ maxWidth: '40rem' }}>
          A role is a named set of permissions, such as "Roster coordinator". Build roles once, then give them
          to people for all shops or just one.
        </p>
        <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')}>
          New role
        </Button>
      </div>
      <div className="grid" style={{ '--min': '19rem' } as React.CSSProperties}>
        {(roles.data ?? []).map((r) => {
          const sensitive = r.permissions.filter((p) => SENSITIVE.includes(p));
          return (
            <article key={r.id} className="card stack" style={{ '--gap': '0.75rem' } as React.CSSProperties}>
              <div className="row spread" style={{ alignItems: 'flex-start' }}>
                <div>
                  <h2>{r.name}</h2>
                  {r.description ? <p className="small muted">{r.description}</p> : null}
                </div>
                <div className="row" style={{ '--gap': '0.15rem' } as React.CSSProperties}>
                  <IconButton label={`Edit ${r.name}`} size="sm" onClick={() => setEditing(r)}>
                    <Pencil />
                  </IconButton>
                  <IconButton label={`Delete ${r.name}`} size="sm" onClick={() => setDeleting(r)}>
                    <Trash />
                  </IconButton>
                </div>
              </div>
              <div className="row wrap" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
                {r.permissions.map((p) => (
                  <span
                    key={p}
                    className={SENSITIVE.includes(p) ? 'pill pill-fizz' : 'pill'}
                    title={PERMISSIONS[p].label}
                  >
                    {PERMISSIONS[p].short}
                  </span>
                ))}
              </div>
              <p className="small muted">
                {plural(usage(r.id), 'person')} ·{' '}
                {sensitive.length ? (
                  <span>Includes sensitive access</span>
                ) : (
                  <span>No financial, contract or confidential access</span>
                )}
              </p>
            </article>
          );
        })}
      </div>
      {roles.data?.length === 0 ? <EmptyState icon={<ShieldCheck />} title="No roles yet" /> : null}

      <RoleDialog role={editing} onClose={() => setEditing(null)} />
      <Dialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete role?"
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => void confirmDelete()}>
              Delete role
            </Button>
          </>
        }
      >
        <p>
          {deleting ? `"${deleting.name}" is given to ${plural(usage(deleting.id), 'person')}.` : ''} They'll
          lose the access it grants straight away.
        </p>
      </Dialog>
    </section>
  );
}

function RoleDialog({ role, onClose }: { role: AdminRoleDto | 'new' | null; onClose: () => void }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [perms, setPerms] = useState<Set<Permission>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!role) return;
    setName(role === 'new' ? '' : role.name);
    setDescription(role === 'new' ? '' : (role.description ?? ''));
    setPerms(new Set(role === 'new' ? [] : role.permissions));
    setError(null);
  }, [role]);

  const toggle = (p: Permission) =>
    setPerms((s) => {
      const next = new Set(s);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body = {
      name,
      description: description.trim() || null,
      permissions: PERMISSION_KEYS.filter((k) => perms.has(k)),
    };
    try {
      if (role === 'new') await api.admin.createRole(body);
      else if (role) await api.admin.updateRole(role.id, body);
      await queryClient.invalidateQueries({ queryKey: ['admin'] });
      toast(role === 'new' ? `Created "${name}"` : `Saved "${name}"`);
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the role.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      wide
      open={role !== null}
      onClose={onClose}
      title={role === 'new' ? 'New role' : 'Edit role'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            type="submit"
            form="role-form"
            variant="primary"
            busy={busy}
            disabled={!name.trim() || perms.size === 0}
          >
            Save role
          </Button>
        </>
      }
    >
      <form id="role-form" className="stack" onSubmit={submit}>
        <div className="field">
          <label htmlFor="role-name">Role name</label>
          <input
            id="role-name"
            className="input"
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Roster coordinator"
          />
        </div>
        <div className="field">
          <label htmlFor="role-desc">
            Description <span className="muted">(optional)</span>
          </label>
          <input
            id="role-desc"
            className="input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="label" style={{ marginBottom: '0.25rem' }}>
            Permissions
          </legend>
          <p className="hint">
            Permissions marked <em>per shop</em> follow the shop chosen when you give someone this role.
          </p>
          {GROUPS.map((group) => (
            <div key={group} className="perm-group">
              <h4>{group}</h4>
              {PERMISSION_KEYS.filter((k) => PERMISSIONS[k].group === group).map((k) => {
                const ownerOnly = k === 'admins.manage' && !me.isOwner;
                return (
                  <label key={k} className="check">
                    <input
                      type="checkbox"
                      checked={perms.has(k)}
                      disabled={ownerOnly}
                      onChange={() => toggle(k)}
                    />
                    <span className="grow">
                      {PERMISSIONS[k].label}
                      <span
                        className="row wrap"
                        style={{ '--gap': '0.3rem', marginTop: '0.2rem' } as React.CSSProperties}
                      >
                        {PERMISSIONS[k].scoped ? (
                          <span className="pill">per shop</span>
                        ) : (
                          <span className="pill">all shops</span>
                        )}
                        {SENSITIVE.includes(k) ? <span className="pill pill-fizz">Sensitive</span> : null}
                        {ownerOnly ? <span className="pill">Owner only</span> : null}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          ))}
        </fieldset>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

// ─── Activity ────────────────────────────────────────────────────────────────

/** The audit log: access changes, confidential details seen or changed, exports and hours overrides. */
function ActivityTab() {
  const [action, setAction] = useState('');
  const log = useInfiniteQuery({
    queryKey: ['admin', 'audit', action],
    queryFn: ({ pageParam }) =>
      api.admin.audit({ action: action || undefined, before: pageParam ?? undefined }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextBefore,
  });
  const events = log.data?.pages.flatMap((p) => p.events) ?? [];

  return (
    <section className="stack" aria-label="Activity">
      <div className="row wrap spread" style={{ alignItems: 'flex-end' }}>
        <p className="muted" style={{ margin: 0, maxWidth: '40rem' }}>
          A record of admin access changes, confidential details seen or changed, exports and hours overrides.
          Kept for two years.
        </p>
        <div className="field">
          <label htmlFor="audit-action">Show</label>
          <select
            id="audit-action"
            className="select"
            value={action}
            onChange={(e) => setAction(e.target.value)}
          >
            <option value="">Everything</option>
            {Object.entries(AUDIT_ACTIONS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </div>
      {log.isPending ? (
        <Spinner />
      ) : events.length === 0 ? (
        <div className="card">
          <EmptyState icon={<ShieldCheck />} title="Nothing recorded yet" />
        </div>
      ) : (
        <div className="card table-scroll">
          <table className="table">
            <caption className="visually-hidden">Activity, newest first</caption>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Who</th>
                <th scope="col">What</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td className="small" title={new Date(e.at).toLocaleString('en-AU')}>
                    {relative(e.at)}
                  </td>
                  <td>{e.actor.name}</td>
                  <td>{e.actionLabel}</td>
                  <td>{e.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {log.hasNextPage ? (
        <div>
          <Button busy={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
            Show older
          </Button>
        </div>
      ) : null}
    </section>
  );
}
