import {
  BUSINESS_STATUS_HINTS,
  BUSINESS_STATUS_LABELS,
  BUSINESS_STATUSES,
  type BusinessDetailDto,
  type BusinessStatus,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, Dialog, FormError, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { can, errorMessage } from '../../lib/rostering';
import { useMe } from '../../lib/session';
import { invalidateBusinesses, seesConfidentialAnywhere } from './common';

/**
 * Adds a business (with its shops and, optionally, its main contact) or edits one's details.
 * Shops and people of an existing business are changed on its page.
 */
export function BusinessDialog({
  open,
  business,
  onClose,
}: {
  open: boolean;
  business?: BusinessDetailDto;
  onClose: () => void;
}) {
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const isNew = !business;
  const shops = useQuery({ queryKey: ['shops'], queryFn: api.shops, enabled: open && isNew });
  const myShops = (shops.data ?? []).filter((s) => can(me, 'people.manage', s.id));

  const [name, setName] = useState('');
  const [craft, setCraft] = useState('');
  const [status, setStatus] = useState<BusinessStatus>('active');
  const [marketplaceId, setMarketplaceId] = useState('');
  const [shopIds, setShopIds] = useState<string[]>([]);
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [sendInvite, setSendInvite] = useState(true);
  const [planTier, setPlanTier] = useState('');
  const [privateNotes, setPrivateNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const showConfidential = business ? business.can.editConfidential : seesConfidentialAnywhere(me);

  useEffect(() => {
    if (!open) return;
    setName(business?.name ?? '');
    setCraft(business?.craft ?? '');
    setStatus(business?.status ?? 'active');
    setMarketplaceId(business?.marketplaceVendorId ?? '');
    setShopIds([]);
    setContactName('');
    setContactEmail('');
    setContactPhone('');
    setSendInvite(true);
    setPlanTier(business?.confidential?.planTier ?? '');
    setPrivateNotes(business?.confidential?.privateNotes ?? '');
    setError(null);
  }, [open, business]);

  // A coordinator for one shop gets it ticked for them.
  useEffect(() => {
    if (open && isNew && myShops.length === 1 && shopIds.length === 0) setShopIds([myShops[0]?.id ?? '']);
  }, [open, isNew, myShops, shopIds.length]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const confidential = showConfidential
      ? { planTier: planTier || null, privateNotes: privateNotes || null }
      : {};
    try {
      if (business) {
        await api.businesses.update(business.id, {
          name,
          craft: craft || null,
          status,
          marketplaceVendorId: marketplaceId || null,
          ...confidential,
        });
        await invalidateBusinesses(queryClient);
        toast(`${name} saved`);
        onClose();
        return;
      }
      const created = await api.businesses.create({
        name,
        craft: craft || null,
        status,
        shopIds,
        marketplaceVendorId: marketplaceId || null,
        ...confidential,
      });
      let note = '';
      if (contactEmail.trim()) {
        try {
          await api.businesses.addPerson(created.id, {
            email: contactEmail,
            name: contactName || undefined,
            phone: contactPhone || null,
            role: 'primary',
            sendInvite,
          });
          note = sendInvite ? ` and a sign-in link sent to ${contactEmail.trim()}` : '';
        } catch (err) {
          toast(
            `${created.name} added, but not its contact: ${errorMessage(err, 'please add them below.')}`,
            'error',
          );
        }
      }
      await invalidateBusinesses(queryClient);
      toast(`${created.name} added${note}`);
      onClose();
      navigate(`/businesses/${created.id}`);
    } catch (err) {
      setError(errorMessage(err, 'Could not save the business.'));
    } finally {
      setBusy(false);
    }
  }

  const toggleShop = (id: string) =>
    setShopIds(shopIds.includes(id) ? shopIds.filter((s) => s !== id) : [...shopIds, id]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title={isNew ? 'Add a business' : `Edit ${business.name}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="business-form" variant="primary" busy={busy}>
            {isNew ? 'Add business' : 'Save'}
          </Button>
        </>
      }
    >
      <form id="business-form" className="stack" onSubmit={save}>
        <div
          className="row wrap"
          style={{ '--gap': '1rem', alignItems: 'flex-start' } as React.CSSProperties}
        >
          <div className="field grow" style={{ minWidth: '14rem' }}>
            <label htmlFor="biz-name">Business name</label>
            <input
              id="biz-name"
              className="input"
              required
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Gumnut Gallery"
            />
          </div>
          <div className="field grow" style={{ minWidth: '14rem' }}>
            <label htmlFor="biz-craft">
              What they make <span className="muted">(optional)</span>
            </label>
            <input
              id="biz-craft"
              className="input"
              maxLength={120}
              value={craft}
              onChange={(e) => setCraft(e.target.value)}
              placeholder="e.g. Botanical prints"
            />
          </div>
        </div>

        {isNew ? (
          <fieldset className="field">
            <legend>Shops they trade at</legend>
            {myShops.length === 0 && !shops.isPending ? (
              <p className="small muted">There are no open shops you manage.</p>
            ) : (
              <div className="row wrap" style={{ '--gap': '0.4rem 1.25rem' } as React.CSSProperties}>
                {myShops.map((s) => (
                  <label key={s.id} className="check">
                    <input
                      type="checkbox"
                      checked={shopIds.includes(s.id)}
                      onChange={() => toggleShop(s.id)}
                    />
                    <span>{s.name}</span>
                  </label>
                ))}
              </div>
            )}
            <span className="hint">Their people join each shop's chat and can be rostered there.</span>
          </fieldset>
        ) : null}

        <fieldset className="field">
          <legend>Status</legend>
          <div className="stack" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
            {BUSINESS_STATUSES.map((s) => (
              <label key={s} className="check" style={{ alignItems: 'flex-start' }}>
                <input type="radio" name="biz-status" checked={status === s} onChange={() => setStatus(s)} />
                <span>
                  <strong>{BUSINESS_STATUS_LABELS[s]}</strong>{' '}
                  <span className="small muted">{BUSINESS_STATUS_HINTS[s]}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        {isNew ? (
          <fieldset className="field">
            <legend>
              Main contact <span className="muted">(optional, you can add people later)</span>
            </legend>
            <div className="row wrap" style={{ '--gap': '0.75rem' } as React.CSSProperties}>
              <div className="field grow" style={{ minWidth: '12rem' }}>
                <label htmlFor="biz-contact-name">Name</label>
                <input
                  id="biz-contact-name"
                  className="input"
                  maxLength={120}
                  value={contactName}
                  onChange={(e) => setContactName(e.target.value)}
                  required={!!contactEmail.trim()}
                />
              </div>
              <div className="field grow" style={{ minWidth: '14rem' }}>
                <label htmlFor="biz-contact-email">Email</label>
                <input
                  id="biz-contact-email"
                  className="input"
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                />
              </div>
              <div className="field" style={{ width: '10rem' }}>
                <label htmlFor="biz-contact-phone">Phone</label>
                <input
                  id="biz-contact-phone"
                  className="input"
                  type="tel"
                  maxLength={40}
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                />
              </div>
            </div>
            <label className="check">
              <input type="checkbox" checked={sendInvite} onChange={(e) => setSendInvite(e.target.checked)} />
              <span>Email them a sign-in link now</span>
            </label>
          </fieldset>
        ) : (
          <div className="field">
            <label htmlFor="biz-marketplace">
              Marketplace vendor ID <span className="muted">(optional)</span>
            </label>
            <input
              id="biz-marketplace"
              className="input"
              maxLength={120}
              value={marketplaceId}
              onChange={(e) => setMarketplaceId(e.target.value)}
              style={{ maxWidth: '16rem' }}
            />
            <span className="hint">Links the business to its shop on the Lemon Fizz website.</span>
          </div>
        )}

        {showConfidential ? (
          <fieldset className="field confidential-fields">
            <legend>Confidential (admins with confidential access only)</legend>
            <div className="field" style={{ maxWidth: '16rem' }}>
              <label htmlFor="biz-plan">Plan</label>
              <input
                id="biz-plan"
                className="input"
                maxLength={60}
                value={planTier}
                onChange={(e) => setPlanTier(e.target.value)}
                placeholder="e.g. Standard"
              />
            </div>
            <div className="field">
              <label htmlFor="biz-notes">Private notes</label>
              <textarea
                id="biz-notes"
                className="textarea"
                rows={3}
                maxLength={2000}
                value={privateNotes}
                onChange={(e) => setPrivateNotes(e.target.value)}
              />
            </div>
          </fieldset>
        ) : null}

        <FormError message={error} />
      </form>
    </Dialog>
  );
}
