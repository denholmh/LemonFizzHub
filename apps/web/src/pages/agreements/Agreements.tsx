import {
  AGREEMENT_FREQUENCIES,
  AGREEMENT_STATUS_LABELS,
  AGREEMENT_STATUSES,
  type AgreementDto,
  type AgreementFrequency,
  type AgreementStatus,
  type AgreementTypeDto,
  type BlockDto,
  dayLabel,
  FREQUENCY_LABELS,
  hoursLabel,
  moneyLabel,
  type NamedRef,
  RENEWAL_LABELS,
  RENT_STATUS_LABELS,
  type RentRowDto,
  type RentStatus,
  type SpaceDto,
  signatureWords,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator, Download, FileSignature, Pencil, Percent, Plus, Send, Trash } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { AttachmentField, MessageAttachments, usePendingFiles } from '../../components/Attachments';
import { Button, Dialog, EmptyState, FormError, IconButton, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { downloadText } from '../../lib/download';
import { plural } from '../../lib/format';
import { useShops } from '../../lib/queries';
import { can, errorMessage, rosterKeys, today } from '../../lib/rostering';
import { useMe } from '../../lib/session';

export const agreementKeys = {
  all: ['agreements'] as const,
  types: () => ['agreements', 'types'] as const,
  spaces: (shopId: string) => ['agreements', 'spaces', shopId] as const,
  business: (businessId: string) => ['agreements', 'business', businessId] as const,
  hours: (blockId: string) => ['agreements', 'hours', blockId] as const,
  rent: (blockId: string) => ['agreements', 'rent', blockId] as const,
};

/** "$45 a week", "$300 a block". */
export const priceWords = (cents: number, frequency: AgreementFrequency) =>
  `${moneyLabel(cents)} ${FREQUENCY_LABELS[frequency]}`;
/** Dollars typed by a person, as cents; empty is null. */
const toCents = (text: string) => (text.trim() === '' ? null : Math.round(Number(text) * 100));
const toDollars = (cents: number | null | undefined) => (cents == null ? '' : (cents / 100).toFixed(2));
const toMinutes = (text: string) => (text.trim() === '' ? null : Math.round(Number(text) * 60));
const toHours = (minutes: number | null | undefined) => (minutes == null ? '' : String(minutes / 60));
const STATUS_PILLS: Record<AgreementStatus, string> = {
  draft: 'pill pill-lemon',
  active: 'pill pill-leaf',
  ended: 'pill',
};

// ─── Agreement types ─────────────────────────────────────────────────────────

/** Organisation-wide kinds of agreement: default price, how often, and hours owed a week. */
export function AgreementTypesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const types = useQuery({ queryKey: agreementKeys.types(), queryFn: api.agreements.types, enabled: open });
  const [editing, setEditing] = useState<AgreementTypeDto | 'new' | null>(null);
  const queryClient = useQueryClient();
  const toast = useToast();

  async function remove(t: AgreementTypeDto) {
    try {
      await api.agreements.removeType(t.id);
      await queryClient.invalidateQueries({ queryKey: agreementKeys.types() });
      toast(`${t.name} deleted`);
    } catch (err) {
      toast(errorMessage(err, 'Could not delete it.'), 'error');
    }
  }

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        title="Agreement types"
        wide
        footer={
          <>
            <Button onClick={onClose}>Close</Button>
            <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')}>
              Add a type
            </Button>
          </>
        }
      >
        <p className="small muted">
          Each agreement has a type: a shelf, a shift vendor place, Young Entrepreneurs. A type's price, how
          often it's charged and the roster hours it owes are the defaults; an agreement can set its own.
        </p>
        {types.isPending ? (
          <Spinner />
        ) : types.data?.length ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Type</th>
                  <th scope="col">Price</th>
                  <th scope="col">Roster hours</th>
                  <th scope="col">Agreements</th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {types.data.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <strong>{t.name}</strong> {t.active ? null : <span className="pill">Turned off</span>}
                      {t.description ? (
                        <span className="small muted" style={{ display: 'block' }}>
                          {t.description}
                        </span>
                      ) : null}
                    </td>
                    <td>{t.priceCents == null ? '—' : priceWords(t.priceCents, t.frequency)}</td>
                    <td>{t.minutesPerWeek ? `${hoursLabel(t.minutesPerWeek)} a week` : 'None'}</td>
                    <td>{t.agreements}</td>
                    <td>
                      <span
                        className="row"
                        style={{ justifyContent: 'flex-end', '--gap': '0.3rem' } as React.CSSProperties}
                      >
                        <IconButton label={`Edit ${t.name}`} size="sm" onClick={() => setEditing(t)}>
                          <Pencil />
                        </IconButton>
                        {t.agreements === 0 ? (
                          <IconButton label={`Delete ${t.name}`} size="sm" onClick={() => void remove(t)}>
                            <Trash />
                          </IconButton>
                        ) : null}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState icon={<FileSignature />} title="No agreement types yet">
            <p>Add the kinds of agreement Lemon Fizz offers, then record each business's agreements.</p>
          </EmptyState>
        )}
      </Dialog>
      <TypeEditor editing={editing} onClose={() => setEditing(null)} />
    </>
  );
}

function TypeEditor({ editing, onClose }: { editing: AgreementTypeDto | 'new' | null; onClose: () => void }) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [price, setPrice] = useState('');
  const [frequency, setFrequency] = useState<AgreementFrequency>('week');
  const [hours, setHours] = useState('');
  const [active, setActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!editing) return;
    const t = editing === 'new' ? null : editing;
    setName(t?.name ?? '');
    setDescription(t?.description ?? '');
    setPrice(toDollars(t?.priceCents));
    setFrequency(t?.frequency ?? 'week');
    setHours(toHours(t?.minutesPerWeek));
    setActive(t?.active ?? true);
    setError(null);
  }, [editing]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    setError(null);
    const body = {
      name,
      description,
      priceCents: toCents(price),
      frequency,
      minutesPerWeek: toMinutes(hours),
      active,
    };
    try {
      if (editing === 'new') await api.agreements.createType(body);
      else await api.agreements.updateType(editing.id, body);
      await queryClient.invalidateQueries({ queryKey: agreementKeys.all });
      toast(editing === 'new' ? `${name.trim()} added` : 'Saved');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the type.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={editing !== null}
      onClose={onClose}
      title={editing === 'new' ? 'New agreement type' : 'Edit agreement type'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} variant="primary" busy={busy}>
            Save
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={save}>
        <div className="field">
          <label htmlFor={`${id}-name`}>Name</label>
          <input
            id={`${id}-name`}
            className="input"
            value={name}
            maxLength={80}
            required
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-desc`}>
            Description <span className="muted">(optional)</span>
          </label>
          <textarea
            id={`${id}-desc`}
            className="textarea"
            rows={2}
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field">
            <label htmlFor={`${id}-price`}>
              Price ($) <span className="muted">(optional)</span>
            </label>
            <input
              id={`${id}-price`}
              className="input"
              type="number"
              min={0}
              step={0.01}
              inputMode="decimal"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor={`${id}-freq`}>Charged</label>
            <select
              id={`${id}-freq`}
              className="select"
              value={frequency}
              onChange={(e) => setFrequency(e.target.value as AgreementFrequency)}
            >
              {AGREEMENT_FREQUENCIES.map((f) => (
                <option key={f} value={f}>
                  {FREQUENCY_LABELS[f]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-hours`}>
              Roster hours a week <span className="muted">(optional)</span>
            </label>
            <input
              id={`${id}-hours`}
              className="input"
              type="number"
              min={0}
              max={60}
              step={0.5}
              inputMode="decimal"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
            />
          </div>
        </div>
        {editing !== 'new' ? (
          <label className="check">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            <span>Can be chosen for new agreements</span>
          </label>
        ) : null}
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

// ─── Spaces ──────────────────────────────────────────────────────────────────

/** A shop's spaces: add, rename, mark out of use, or delete one never used. */
export function SpacesDialog({ shop, onClose }: { shop: NamedRef | null; onClose: () => void }) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const spaces = useQuery({
    queryKey: agreementKeys.spaces(shop?.id ?? ''),
    queryFn: () => api.agreements.spaces(shop?.id ?? ''),
    enabled: !!shop,
  });
  const [editing, setEditing] = useState<SpaceDto | null>(null);
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState('');
  const [size, setSize] = useState('');
  const [outOfUse, setOutOfUse] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function edit(s: SpaceDto | null) {
    setEditing(s);
    setLabel(s?.label ?? '');
    setKind(s?.kind ?? '');
    setSize(s?.size ?? '');
    setOutOfUse(s?.outOfUse ?? false);
    setError(null);
  }
  const refresh = () => queryClient.invalidateQueries({ queryKey: agreementKeys.spaces(shop?.id ?? '') });

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!shop) return;
    setBusy(true);
    setError(null);
    const body = { label, kind, size, outOfUse };
    try {
      if (editing) await api.agreements.updateSpace(editing.id, body);
      else await api.agreements.createSpace(shop.id, body);
      await refresh();
      toast(editing ? 'Saved' : `${label.trim()} added`);
      edit(null);
    } catch (err) {
      setError(errorMessage(err, 'Could not save the space.'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(s: SpaceDto) {
    try {
      await api.agreements.removeSpace(s.id);
      await refresh();
      toast(`${s.label} deleted`);
    } catch (err) {
      toast(errorMessage(err, 'Could not delete it.'), 'error');
    }
  }

  return (
    <Dialog
      open={!!shop}
      onClose={onClose}
      title={`Spaces at ${shop?.name ?? ''}`}
      wide
      footer={<Button onClick={onClose}>Close</Button>}
    >
      <div className="stack">
        {spaces.isPending ? (
          <Spinner />
        ) : spaces.data?.length ? (
          <ul className="list">
            {spaces.data.map((s) => (
              <li key={s.id} className="list-row">
                <span className="grow">
                  <strong>{s.label}</strong>{' '}
                  <span className="small muted">{[s.kind, s.size].filter(Boolean).join(' · ')}</span>
                  <span className="small" style={{ display: 'block' }}>
                    {s.outOfUse ? 'Out of use' : s.heldBy ? `Held by ${s.heldBy.name}` : 'Free'}
                  </span>
                </span>
                <IconButton label={`Edit ${s.label}`} size="sm" onClick={() => edit(s)}>
                  <Pencil />
                </IconButton>
                {!s.heldBy ? (
                  <IconButton label={`Delete ${s.label}`} size="sm" onClick={() => void remove(s)}>
                    <Trash />
                  </IconButton>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No spaces yet. Add the shelves, cabinets and bays businesses rent here.</p>
        )}

        <form className="stack card" onSubmit={save} style={{ '--gap': '0.6rem' } as React.CSSProperties}>
          <h3 className="small-heading">{editing ? `Edit ${editing.label}` : 'Add a space'}</h3>
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <div className="field">
              <label htmlFor={`${id}-label`}>Name</label>
              <input
                id={`${id}-label`}
                className="input"
                value={label}
                maxLength={60}
                required
                placeholder="e.g. Shelf A3"
                onChange={(e) => setLabel(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor={`${id}-kind`}>
                Kind <span className="muted">(optional)</span>
              </label>
              <input
                id={`${id}-kind`}
                className="input"
                value={kind}
                maxLength={40}
                placeholder="Shelf, cabinet, bay"
                onChange={(e) => setKind(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor={`${id}-size`}>
                Size <span className="muted">(optional)</span>
              </label>
              <input
                id={`${id}-size`}
                className="input"
                value={size}
                maxLength={60}
                placeholder="e.g. 60 cm"
                onChange={(e) => setSize(e.target.value)}
              />
            </div>
          </div>
          {editing ? (
            <label className="check">
              <input type="checkbox" checked={outOfUse} onChange={(e) => setOutOfUse(e.target.checked)} />
              <span>Out of use: can't be given to anyone</span>
            </label>
          ) : null}
          <FormError message={error} />
          <div className="row">
            {editing ? <Button onClick={() => edit(null)}>Cancel</Button> : null}
            <Button type="submit" variant="primary" busy={busy} icon={editing ? undefined : <Plus />}>
              {editing ? 'Save space' : 'Add space'}
            </Button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}

// ─── A business's agreements ─────────────────────────────────────────────────

const dates = (a: Pick<AgreementDto, 'startsOn' | 'endsOn'>) =>
  a.endsOn ? `${dayLabel(a.startsOn)} – ${dayLabel(a.endsOn)}` : `From ${dayLabel(a.startsOn)}`;

/** On a business's page, for admins who can see its agreements. */
export function AgreementsCard({ businessId, businessName }: { businessId: string; businessName: string }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const list = useQuery({
    queryKey: agreementKeys.business(businessId),
    queryFn: () => api.agreements.forBusiness(businessId),
  });
  const [editing, setEditing] = useState<AgreementDto | 'new' | null>(null);
  const canAdd = can(me, 'agreements.manage');

  async function remove(a: AgreementDto) {
    try {
      await api.agreements.remove(a.id);
      await queryClient.invalidateQueries({ queryKey: agreementKeys.all });
      toast('Draft deleted');
    } catch (err) {
      toast(errorMessage(err, 'Could not delete it.'), 'error');
    }
  }

  async function askToSign(a: AgreementDto) {
    try {
      await api.agreements.requestSignature(a.id);
      await queryClient.invalidateQueries({ queryKey: agreementKeys.all });
      toast(`Asked ${businessName} to sign it`);
    } catch (err) {
      toast(errorMessage(err, 'Could not ask them to sign it.'), 'error');
    }
  }

  return (
    <section className="card stack" aria-labelledby="agreements-heading">
      <div className="card-header" style={{ marginBottom: 0 }}>
        <h2 id="agreements-heading">Agreements</h2>
        {canAdd ? (
          <Button size="sm" icon={<Plus />} onClick={() => setEditing('new')}>
            Add agreement
          </Button>
        ) : null}
      </div>
      {list.isPending ? (
        <Spinner />
      ) : list.isError ? (
        <p className="muted">{errorMessage(list.error, 'Could not load the agreements.')}</p>
      ) : list.data.length === 0 ? (
        <p className="muted">No agreements recorded yet.</p>
      ) : (
        <ul className="list">
          {list.data.map((a) => (
            <li key={a.id} className="list-row">
              <span className="grow">
                <strong>{a.type.name}</strong>{' '}
                <span className="muted">
                  {a.shop.name}
                  {a.space ? `, ${a.space.name}` : ''}
                </span>
                <span className="small" style={{ display: 'block' }}>
                  {[
                    dates(a),
                    a.minutesPerWeek ? `${hoursLabel(a.minutesPerWeek)} a week on the roster` : null,
                    a.priceCents != null ? priceWords(a.priceCents, a.frequency) : null,
                    a.discountPercent ? `${a.discountPercent}% off` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {a.notes ? (
                  <span className="small muted" style={{ display: 'block' }}>
                    {a.notes}
                  </span>
                ) : null}
                {signatureWords(a) ? (
                  <span
                    className={`small sign-status ${a.signature.signedAt ? 'signed-line' : 'muted'}`}
                    style={{ display: 'block' }}
                  >
                    <FileSignature aria-hidden /> {signatureWords(a)}
                  </span>
                ) : null}
                {a.documents.length ? <MessageAttachments attachments={a.documents} /> : null}
              </span>
              <span className={STATUS_PILLS[a.status]}>{AGREEMENT_STATUS_LABELS[a.status]}</span>
              {can(me, 'agreements.manage', a.shop.id) ? (
                <>
                  {a.status !== 'ended' && !a.signature.signedAt ? (
                    <Button size="sm" icon={<Send />} onClick={() => void askToSign(a)}>
                      {a.signature.requestedAt ? 'Ask again' : 'Ask to sign'}
                    </Button>
                  ) : null}
                  <IconButton
                    label={`Edit the ${a.type.name} agreement`}
                    size="sm"
                    onClick={() => setEditing(a)}
                  >
                    <Pencil />
                  </IconButton>
                  {a.status === 'draft' ? (
                    <IconButton label="Delete this draft" size="sm" onClick={() => void remove(a)}>
                      <Trash />
                    </IconButton>
                  ) : null}
                </>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <p className="small muted">
        Confidential: only admins who look after agreements see these. {businessName} sees its own, with their
        documents, once they're active or you've asked them to sign. Changing the terms or documents of a
        signed agreement means asking them to sign again.
      </p>
      <AgreementDialog businessId={businessId} editing={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

function AgreementDialog({
  businessId,
  editing,
  onClose,
}: {
  businessId: string;
  editing: AgreementDto | 'new' | null;
  onClose: () => void;
}) {
  const id = useId();
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const shops = useShops();
  const types = useQuery({
    queryKey: agreementKeys.types(),
    queryFn: api.agreements.types,
    enabled: editing !== null,
  });
  const myShops = (shops.data ?? []).filter((s) => can(me, 'agreements.manage', s.id));
  const [shopId, setShopId] = useState('');
  const [spaceId, setSpaceId] = useState('');
  const [typeId, setTypeId] = useState('');
  const [startsOn, setStartsOn] = useState(today());
  const [endsOn, setEndsOn] = useState('');
  const [status, setStatus] = useState<AgreementStatus>('active');
  const [price, setPrice] = useState('');
  const [frequency, setFrequency] = useState<AgreementFrequency | ''>('');
  const [hours, setHours] = useState('');
  const [discount, setDiscount] = useState('0');
  const [signedOn, setSignedOn] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tray = usePendingFiles();
  const { reset } = tray;
  const spaces = useQuery({
    queryKey: agreementKeys.spaces(shopId),
    queryFn: () => api.agreements.spaces(shopId),
    enabled: !!shopId && editing !== null,
  });

  useEffect(() => {
    if (!editing) return;
    const a = editing === 'new' ? null : editing;
    setShopId(a?.shop.id ?? '');
    setSpaceId(a?.space?.id ?? '');
    setTypeId(a?.type.id ?? '');
    setStartsOn(a?.startsOn ?? today());
    setEndsOn(a?.endsOn ?? '');
    setStatus(a?.status ?? 'active');
    setPrice(toDollars(a?.ownPriceCents));
    setFrequency(a?.ownFrequency ?? '');
    setHours(toHours(a?.ownMinutesPerWeek));
    setDiscount(String(a?.discountPercent ?? 0));
    setSignedOn(a?.signedOn ?? '');
    setNotes(a?.notes ?? '');
    reset(a?.documents ?? []);
    setError(null);
  }, [editing, reset]);
  useEffect(() => {
    if (editing === 'new' && !shopId && myShops[0]) setShopId(myShops[0].id);
  }, [editing, shopId, myShops]);

  const type = types.data?.find((t) => t.id === typeId);
  const choosable = (types.data ?? []).filter((t) => t.active || t.id === typeId);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    if (!typeId) return setError('Choose the type of agreement.');
    if (tray.uploading) return setError('Wait for the documents to finish uploading.');
    if (tray.failed) return setError('Remove the documents that could not be uploaded.');
    setBusy(true);
    setError(null);
    const body = {
      shopId,
      spaceId: spaceId || null,
      typeId,
      startsOn,
      endsOn: endsOn || null,
      status,
      priceCents: toCents(price),
      frequency: frequency || null,
      minutesPerWeek: toMinutes(hours),
      discountPercent: Number(discount) || 0,
      signedOn: signedOn || null,
      notes,
      attachmentIds: tray.readyIds,
    };
    try {
      if (editing === 'new') await api.agreements.create(businessId, body);
      else await api.agreements.update(editing.id, body);
      await queryClient.invalidateQueries({ queryKey: agreementKeys.all });
      await queryClient.invalidateQueries({ queryKey: ['businesses'] });
      toast(editing === 'new' ? 'Agreement added' : 'Agreement saved');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the agreement.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={editing !== null}
      onClose={onClose}
      wide
      title={editing === 'new' ? 'New agreement' : 'Edit agreement'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} variant="primary" busy={busy}>
            Save agreement
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={save}>
        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field">
            <label htmlFor={`${id}-shop`}>Shop</label>
            <select
              id={`${id}-shop`}
              className="select"
              value={shopId}
              required
              onChange={(e) => {
                setShopId(e.target.value);
                setSpaceId('');
              }}
            >
              {myShops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-space`}>Space</label>
            <select
              id={`${id}-space`}
              className="select"
              value={spaceId}
              onChange={(e) => setSpaceId(e.target.value)}
            >
              <option value="">No particular space</option>
              {(spaces.data ?? []).map((s) => (
                <option key={s.id} value={s.id} disabled={s.outOfUse && s.id !== spaceId}>
                  {s.label}
                  {s.outOfUse ? ' (out of use)' : s.heldBy ? ` (held by ${s.heldBy.name})` : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-type`}>Type</label>
            <select
              id={`${id}-type`}
              className="select"
              value={typeId}
              required
              onChange={(e) => setTypeId(e.target.value)}
            >
              <option value="">Choose…</option>
              {choosable.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        {types.data && types.data.length === 0 ? (
          <p className="small muted">Add agreement types first, from Businesses → Agreement types.</p>
        ) : null}
        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field">
            <label htmlFor={`${id}-start`}>Starts</label>
            <input
              id={`${id}-start`}
              className="input"
              type="date"
              required
              value={startsOn}
              onChange={(e) => setStartsOn(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor={`${id}-end`}>
              Ends <span className="muted">(optional)</span>
            </label>
            <input
              id={`${id}-end`}
              className="input"
              type="date"
              min={startsOn}
              value={endsOn}
              onChange={(e) => setEndsOn(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor={`${id}-status`}>Status</label>
            <select
              id={`${id}-status`}
              className="select"
              value={status}
              onChange={(e) => setStatus(e.target.value as AgreementStatus)}
            >
              {AGREEMENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {AGREEMENT_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-signed`}>
              Signed <span className="muted">(optional)</span>
            </label>
            <input
              id={`${id}-signed`}
              className="input"
              type="date"
              value={signedOn}
              onChange={(e) => setSignedOn(e.target.value)}
            />
          </div>
        </div>
        <fieldset className="field stack" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
          <legend>Terms</legend>
          <span className="hint">
            {type
              ? `Leave blank to use the ${type.name} defaults: ${
                  type.priceCents != null ? priceWords(type.priceCents, type.frequency) : 'no price'
                }, ${type.minutesPerWeek ? `${hoursLabel(type.minutesPerWeek)} a week` : 'no roster hours'}.`
              : 'Leave blank to use the type’s defaults.'}
          </span>
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <div className="field">
              <label htmlFor={`${id}-price`}>Price ($)</label>
              <input
                id={`${id}-price`}
                className="input"
                type="number"
                min={0}
                step={0.01}
                inputMode="decimal"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor={`${id}-freq`}>Charged</label>
              <select
                id={`${id}-freq`}
                className="select"
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as AgreementFrequency | '')}
              >
                <option value="">As the type</option>
                {AGREEMENT_FREQUENCIES.map((f) => (
                  <option key={f} value={f}>
                    {FREQUENCY_LABELS[f]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${id}-hours`}>Roster hours a week</label>
              <input
                id={`${id}-hours`}
                className="input"
                type="number"
                min={0}
                max={60}
                step={0.5}
                inputMode="decimal"
                value={hours}
                onChange={(e) => setHours(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor={`${id}-discount`}>Discount (%)</label>
              <input
                id={`${id}-discount`}
                className="input"
                type="number"
                min={0}
                max={100}
                step={1}
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
              />
            </div>
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor={`${id}-notes`}>
            Notes <span className="muted">(optional, confidential)</span>
          </label>
          <textarea
            id={`${id}-notes`}
            className="textarea"
            rows={2}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
        <AttachmentField
          tray={tray}
          limit={10}
          label="Documents"
          addLabel="Add documents"
          hint="The agreement itself, a floor plan, anything they should read. The business sees these."
        />
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

// ─── A block: hours and rent from agreements ─────────────────────────────────

/** On the Hours tab: work required hours out from agreements (for admins who adjust hours). */
export function AgreementHoursButton({ shopId, block }: { shopId: string; block: BlockDto }) {
  const me = useMe();
  const [open, setOpen] = useState(false);
  if (!can(me, 'hours.manage', shopId)) return null;
  return (
    <>
      <Button icon={<Calculator />} onClick={() => setOpen(true)}>
        Work out from agreements
      </Button>
      <AgreementHoursDialog block={open ? block : null} onClose={() => setOpen(false)} />
    </>
  );
}

/** On the Hours tab: the rent the block's agreements bring in (financial). */
export function BlockRent({ shopId, block }: { shopId: string; block: BlockDto }) {
  const me = useMe();
  if (!can(me, 'finance.view', shopId) && !can(me, 'agreements.manage', shopId)) return null;
  return <RentCard block={block} />;
}

function AgreementHoursDialog({ block, onClose }: { block: BlockDto | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const preview = useQuery({
    queryKey: agreementKeys.hours(block?.id ?? ''),
    queryFn: () => api.agreements.blockHours(block?.id ?? ''),
    enabled: !!block,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changes = (preview.data?.rows ?? []).filter(
    (r) => r.agreements > 0 && r.currentMinutes !== r.calculatedMinutes,
  );

  async function apply() {
    if (!block) return;
    setBusy(true);
    setError(null);
    try {
      await api.agreements.applyBlockHours(block.id);
      await queryClient.invalidateQueries({ queryKey: agreementKeys.hours(block.id) });
      await queryClient.invalidateQueries({ queryKey: rosterKeys.hours(block.id) });
      toast(`Required hours set for ${plural(changes.length, 'business')}`);
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not set the hours.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={!!block}
      onClose={onClose}
      wide
      title={`Required hours from agreements, ${block?.name ?? ''}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" busy={busy} disabled={changes.length === 0} onClick={() => void apply()}>
            {changes.length ? `Set ${plural(changes.length, 'business')}` : 'Nothing to change'}
          </Button>
        </>
      }
    >
      <p className="small muted">
        Each active agreement owes its roster hours a week for the days it's in force during the block, to the
        half hour. Businesses without agreements keep the hours set by hand, and you can still adjust any
        figure afterwards.
      </p>
      {preview.isPending ? (
        <Spinner />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Agreements</th>
                <th scope="col">Set now</th>
                <th scope="col">From agreements</th>
              </tr>
            </thead>
            <tbody>
              {(preview.data?.rows ?? []).map((r) => {
                const differs = r.agreements > 0 && r.currentMinutes !== r.calculatedMinutes;
                return (
                  <tr key={r.business.id}>
                    <th scope="row">{r.business.name}</th>
                    <td>{r.agreements || '—'}</td>
                    <td>{r.currentMinutes == null ? 'Not set' : hoursLabel(r.currentMinutes)}</td>
                    <td>
                      {r.agreements ? (
                        <strong className={differs ? undefined : 'muted'}>
                          {hoursLabel(r.calculatedMinutes)}
                        </strong>
                      ) : (
                        <span className="muted">Kept as is</span>
                      )}
                      {differs ? (
                        <span className="pill pill-lemon" style={{ marginLeft: '0.4rem' }}>
                          Changes
                        </span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <FormError message={error} />
    </Dialog>
  );
}

const RENT_PILLS: Record<RentStatus, string> = {
  nothing: 'pill',
  unpaid: 'pill pill-danger',
  part: 'pill pill-lemon',
  paid: 'pill pill-leaf',
};
/** "+$20.00", "−$15.00". */
const signedMoney = (cents: number) => `${cents < 0 ? '−' : '+'}${moneyLabel(Math.abs(cents))}`;

/**
 * Rent for the block: what each business owes from its agreements (with the block's uplift, such as
 * for Christmas), any change made by hand, what's been paid, and what's still to pay.
 */
function RentCard({ block }: { block: BlockDto }) {
  const me = useMe();
  const toast = useToast();
  const queryClient = useQueryClient();
  const manage = can(me, 'agreements.manage', block.shopId);
  const rent = useQuery({
    queryKey: agreementKeys.rent(block.id),
    queryFn: () => api.agreements.rent(block.id),
  });
  const [exporting, setExporting] = useState(false);
  const [editing, setEditing] = useState<RentRowDto | null>(null);
  const [upliftOpen, setUpliftOpen] = useState(false);
  const [paying, setPaying] = useState<string | null>(null);
  if (!rent.data || (rent.data.rows.length === 0 && rent.data.upliftPercent === 0)) return null;
  const r = rent.data;

  async function exportRent() {
    setExporting(true);
    try {
      const { fileName, csv } = await api.agreements.exportRent(block.id);
      downloadText(fileName, csv);
    } catch (err) {
      toast(errorMessage(err, 'Could not export the rent.'), 'error');
    } finally {
      setExporting(false);
    }
  }

  /** Everything due, paid today. */
  async function markPaid(row: RentRowDto) {
    setPaying(row.business.id);
    try {
      const next = await api.agreements.recordRent(block.id, row.business.id, {
        adjustmentCents: row.adjustmentCents,
        adjustmentNote: row.adjustmentNote,
        paidCents: row.dueCents,
        paidOn: today(),
        paymentNote: row.paymentNote,
      });
      queryClient.setQueryData(agreementKeys.rent(block.id), next);
      toast(`${row.business.name} marked as paid`);
    } catch (err) {
      toast(errorMessage(err, 'Could not record the payment.'), 'error');
    } finally {
      setPaying(null);
    }
  }

  return (
    <section
      className="card stack rent-card"
      aria-labelledby={`rent-${block.id}`}
      style={{ '--gap': '0.75rem', width: '100%' } as React.CSSProperties}
    >
      <div className="card-header" style={{ marginBottom: 0 }}>
        <h3 id={`rent-${block.id}`}>Rent this block</h3>
        <span className="row wrap">
          {manage ? (
            <Button size="sm" icon={<Percent />} onClick={() => setUpliftOpen(true)}>
              {r.upliftPercent ? `Uplift ${r.upliftPercent}%` : 'Add an uplift'}
            </Button>
          ) : null}
          <Button size="sm" icon={<Download />} busy={exporting} onClick={() => void exportRent()}>
            Export CSV
          </Button>
        </span>
      </div>
      <p className="rent-totals">
        <span>
          <strong>{moneyLabel(r.totalCents)}</strong> <span className="muted">due</span>
        </span>
        <span>
          <strong>{moneyLabel(r.paidCents)}</strong> <span className="muted">paid</span>
        </span>
        <span>
          <strong className={r.outstandingCents ? 'text-danger' : undefined}>
            {moneyLabel(r.outstandingCents)}
          </strong>{' '}
          <span className="muted">still to pay</span>
        </span>
      </p>
      {r.rows.length ? (
        <div className="table-wrap">
          <table className="table">
            <caption className="visually-hidden">Rent by business for {block.name}</caption>
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Due</th>
                <th scope="col">Paid</th>
                <th scope="col">Status</th>
                {manage ? (
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {r.rows.map((row) => (
                <tr key={row.business.id}>
                  <th scope="row">
                    {row.business.name}
                    <span className="small muted" style={{ display: 'block', fontWeight: 400 }}>
                      {row.agreements.length
                        ? row.agreements.map((a) => `${a.type}${a.space ? `, ${a.space}` : ''}`).join('; ')
                        : 'No agreements in force'}
                    </span>
                  </th>
                  <td>
                    {moneyLabel(row.dueCents)}
                    {row.adjustmentCents ? (
                      <span className="small muted" style={{ display: 'block' }}>
                        {signedMoney(row.adjustmentCents)} by hand: {row.adjustmentNote}
                      </span>
                    ) : null}
                  </td>
                  <td>
                    {row.paidCents ? moneyLabel(row.paidCents) : '—'}
                    {row.paidOn ? (
                      <span className="small muted" style={{ display: 'block' }}>
                        {dayLabel(row.paidOn)}
                        {row.paymentNote ? `, ${row.paymentNote}` : ''}
                      </span>
                    ) : null}
                  </td>
                  <td>
                    <span className={RENT_PILLS[row.status]}>
                      {row.status === 'part'
                        ? `${moneyLabel(row.outstandingCents)} to pay`
                        : RENT_STATUS_LABELS[row.status]}
                    </span>
                  </td>
                  {manage ? (
                    <td>
                      <span className="row" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                        {row.outstandingCents > 0 ? (
                          <Button
                            size="sm"
                            busy={paying === row.business.id}
                            aria-label={`Mark paid: ${row.business.name}`}
                            onClick={() => void markPaid(row)}
                          >
                            Mark paid
                          </Button>
                        ) : null}
                        <IconButton
                          label={`Change rent or payment for ${row.business.name}`}
                          size="sm"
                          onClick={() => setEditing(row)}
                        >
                          <Pencil />
                        </IconButton>
                      </span>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">No agreements are in force during this block.</p>
      )}
      <p className="small muted">
        What the agreements charge for the block, pro rata
        {r.upliftPercent
          ? `, with a ${r.upliftPercent}% uplift on weekly, monthly and block rent (not one-off charges)`
          : ''}
        . Payments are recorded here by hand until invoicing is connected.
      </p>
      <RentRecordDialog block={block} row={editing} onClose={() => setEditing(null)} />
      <UpliftDialog
        block={block}
        open={upliftOpen}
        current={r.upliftPercent}
        onClose={() => setUpliftOpen(false)}
      />
    </section>
  );
}

function UpliftDialog({
  block,
  open,
  current,
  onClose,
}: {
  block: BlockDto;
  open: boolean;
  current: number;
  onClose: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [percent, setPercent] = useState(String(current));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setPercent(String(current));
      setError(null);
    }
  }, [open, current]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await api.agreements.setRentUplift(block.id, { percent: Number(percent) || 0 });
      queryClient.setQueryData(agreementKeys.rent(block.id), next);
      toast(next.upliftPercent ? `Uplift set to ${next.upliftPercent}%` : 'Uplift removed');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not set the uplift.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Rent uplift, ${block.name}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} variant="primary" busy={busy}>
            Save uplift
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={save}>
        <div className="field">
          <label htmlFor={`${id}-percent`}>Uplift (%)</label>
          <input
            id={`${id}-percent`}
            className="input"
            type="number"
            min={0}
            max={200}
            step={1}
            inputMode="numeric"
            aria-describedby={`${id}-hint`}
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
            style={{ maxWidth: '8rem' }}
          />
          <span id={`${id}-hint`} className="hint">
            Extra on weekly, monthly and block rent for this block only, such as 20 for Christmas. One-off
            charges aren't uplifted. 0 for none.
          </span>
        </div>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

/** A change to a business's rent for the block (with why), and what it has paid. */
function RentRecordDialog({
  block,
  row,
  onClose,
}: {
  block: BlockDto;
  row: RentRowDto | null;
  onClose: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [adjustment, setAdjustment] = useState('');
  const [adjustmentNote, setAdjustmentNote] = useState('');
  const [paid, setPaid] = useState('');
  const [paidOn, setPaidOn] = useState('');
  const [paymentNote, setPaymentNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!row) return;
    setAdjustment(row.adjustmentCents ? (row.adjustmentCents / 100).toFixed(2) : '');
    setAdjustmentNote(row.adjustmentNote ?? '');
    setPaid(row.paidCents ? (row.paidCents / 100).toFixed(2) : '');
    setPaidOn(row.paidOn ?? '');
    setPaymentNote(row.paymentNote ?? '');
    setError(null);
  }, [row]);

  const adjustmentCents = Math.round((Number(adjustment) || 0) * 100);
  const due = row ? Math.max(0, row.calculatedCents + adjustmentCents) : 0;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!row) return;
    const paidCents = Math.round((Number(paid) || 0) * 100);
    if (adjustmentCents !== 0 && !adjustmentNote.trim()) return setError('Say why the rent was changed.');
    if (paidCents > 0 && !paidOn) return setError('Add the date it was paid.');
    setBusy(true);
    setError(null);
    try {
      const next = await api.agreements.recordRent(block.id, row.business.id, {
        adjustmentCents,
        adjustmentNote,
        paidCents,
        paidOn: paidCents > 0 ? paidOn : null,
        paymentNote,
      });
      queryClient.setQueryData(agreementKeys.rent(block.id), next);
      toast(`Saved for ${row.business.name}`);
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save it.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={!!row}
      onClose={onClose}
      title={`Rent for ${row?.business.name ?? ''}, ${block.name}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} variant="primary" busy={busy}>
            Save
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={save}>
        <p className="small">
          From agreements: <strong>{moneyLabel(row?.calculatedCents ?? 0)}</strong>
          {row?.agreements.some((a) => a.upliftCents)
            ? `, including ${moneyLabel(row.agreements.reduce((n, a) => n + a.upliftCents, 0))} uplift`
            : ''}
          . Due with your change: <strong>{moneyLabel(due)}</strong>.
        </p>
        <fieldset className="field stack" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
          <legend>Change by hand</legend>
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <div className="field">
              <label htmlFor={`${id}-adj`}>Amount ($)</label>
              <input
                id={`${id}-adj`}
                className="input"
                type="number"
                step={0.01}
                inputMode="decimal"
                aria-describedby={`${id}-adj-hint`}
                value={adjustment}
                onChange={(e) => setAdjustment(e.target.value)}
                style={{ maxWidth: '9rem' }}
              />
            </div>
            <div className="field grow">
              <label htmlFor={`${id}-adj-note`}>Why</label>
              <input
                id={`${id}-adj-note`}
                className="input"
                maxLength={500}
                value={adjustmentNote}
                onChange={(e) => setAdjustmentNote(e.target.value)}
              />
            </div>
          </div>
          <span id={`${id}-adj-hint`} className="hint">
            Negative for a discount or credit, such as −20 for a week the shop was closed.
          </span>
        </fieldset>
        <fieldset className="field stack" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
          <legend>Paid</legend>
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <div className="field">
              <label htmlFor={`${id}-paid`}>Amount paid ($)</label>
              <input
                id={`${id}-paid`}
                className="input"
                type="number"
                min={0}
                step={0.01}
                inputMode="decimal"
                value={paid}
                onChange={(e) => setPaid(e.target.value)}
                style={{ maxWidth: '9rem' }}
              />
            </div>
            <div className="field">
              <label htmlFor={`${id}-paid-on`}>Paid on</label>
              <input
                id={`${id}-paid-on`}
                className="input"
                type="date"
                value={paidOn}
                onChange={(e) => setPaidOn(e.target.value)}
              />
            </div>
            <Button
              size="sm"
              onClick={() => {
                setPaid((due / 100).toFixed(2));
                if (!paidOn) setPaidOn(today());
              }}
            >
              Paid in full
            </Button>
          </div>
          <div className="field">
            <label htmlFor={`${id}-pay-note`}>
              Payment note <span className="muted">(optional)</span>
            </label>
            <input
              id={`${id}-pay-note`}
              className="input"
              maxLength={500}
              placeholder="Bank transfer, cash, Square…"
              value={paymentNote}
              onChange={(e) => setPaymentNote(e.target.value)}
            />
          </div>
        </fieldset>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

// ─── Renewals ────────────────────────────────────────────────────────────────

/** On the Hours tab: who's staying after the block, who's leaving, who wants a change. */
export function BlockRenewals({ shopId, block }: { shopId: string; block: BlockDto }) {
  const me = useMe();
  const seen = can(me, 'agreements.manage', shopId) || can(me, 'people.view_confidential', shopId);
  const canEnd = can(me, 'agreements.manage', shopId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const renewals = useQuery({
    queryKey: ['agreements', 'renewals', block.id],
    queryFn: () => api.agreements.renewals(block.id),
    enabled: seen,
  });
  const [busy, setBusy] = useState(false);
  if (!seen || !renewals.data || renewals.data.rows.length === 0) return null;
  const rows = renewals.data.rows;
  const count = (d: string | null) => rows.filter((r) => (r.answer?.decision ?? null) === d).length;
  const leavingOpen = rows.filter(
    (r) => r.answer?.decision === 'leave' && (!r.endsOn || r.endsOn > block.endsOn),
  );

  async function endLeavers() {
    setBusy(true);
    try {
      const res = await api.agreements.endLeavers(block.id);
      await queryClient.invalidateQueries({ queryKey: agreementKeys.all });
      toast(`${plural(res.ended, 'agreement')} now end on ${dayLabel(block.endsOn)}`);
    } catch (err) {
      toast(errorMessage(err, 'Could not end them.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="card stack"
      aria-labelledby={`renewals-${block.id}`}
      style={{ '--gap': '0.6rem', width: '100%' } as React.CSSProperties}
    >
      <div className="card-header" style={{ marginBottom: 0 }}>
        <h3 id={`renewals-${block.id}`}>After {block.name}</h3>
        {renewals.data.deadline ? (
          <span className="small muted">Answers due {dayLabel(renewals.data.deadline)}</span>
        ) : null}
      </div>
      <div className="row wrap" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
        <span className="pill pill-leaf">{count('stay')} staying</span>
        <span className="pill pill-danger">{count('leave')} leaving</span>
        <span className="pill pill-lemon">{count('change')} want a change</span>
        <span className="pill">{count(null)} not answered (they stay)</span>
      </div>
      <details open={rows.length <= 12}>
        <summary className="small">Each agreement</summary>
        <ul className="plain-list small">
          {rows.map((r) => (
            <li key={r.agreementId}>
              <strong>{r.business.name}</strong>{' '}
              <span className="muted">
                {r.type}
                {r.space ? `, ${r.space}` : ''}
              </span>
              {': '}
              {r.answer ? RENEWAL_LABELS[r.answer.decision] : <span className="muted">No answer yet</span>}
              {r.answer?.note ? <em> “{r.answer.note}”</em> : null}
            </li>
          ))}
        </ul>
      </details>
      {canEnd && leavingOpen.length ? (
        <div className="row">
          <Button size="sm" busy={busy} onClick={() => void endLeavers()}>
            End {plural(leavingOpen.length, 'leaving agreement')} on {dayLabel(block.endsOn)}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
