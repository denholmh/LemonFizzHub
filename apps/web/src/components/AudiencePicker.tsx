import { type NamedRef, TARGET_LABELS, type TargetDto, type TargetKind } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../lib/api';
import { Button, IconButton } from './ui';

/** One entry in who something goes to; agreement types can be narrowed to a shop. */
export type AudienceTarget = {
  kind: TargetKind;
  id: string | null;
  name: string;
  shop?: NamedRef | null;
};

const SUFFIX: Partial<Record<TargetKind, string>> = {
  business: ' (business)',
  shop: ' (shop)',
  group: ' (group)',
};

const agreementWords = (type: string, shop: NamedRef | null | undefined) =>
  `${type} agreements${shop ? ` at ${shop.name}` : ''}`;

export const audienceLabel = (t: AudienceTarget) =>
  t.kind === 'everyone'
    ? 'Everyone'
    : t.kind === 'agreement_type'
      ? agreementWords(t.name, t.shop)
      : `${t.name}${SUFFIX[t.kind] ?? ''}`;

/** Words for a saved audience: "Blackwood (shop), Shelf agreements at Blackwood". */
export function audienceWords(audience: TargetDto[]): string {
  return audience
    .map((t) =>
      t.kind === 'agreement_type' && t.target
        ? agreementWords(t.target.name, t.shop)
        : t.target
          ? `${t.target.name}${SUFFIX[t.kind] ?? ''}`
          : TARGET_LABELS[t.kind],
    )
    .join(', ');
}

/** For the request: kind, id and, for agreement types, the shop. */
export const audienceRequest = (value: AudienceTarget[]) =>
  value.map((t) => ({ kind: t.kind, id: t.id, shopId: t.shop?.id ?? null }));

/**
 * Choose who something goes to: everyone, shops, groups, businesses, people, or businesses holding
 * an agreement of a type (at one shop, or any), which is how onboarding follows agreements.
 */
export function AudiencePicker({
  value,
  onChange,
  legend = 'Who it goes to',
}: {
  value: AudienceTarget[];
  onChange: (next: AudienceTarget[]) => void;
  legend?: string;
}) {
  const id = useId();
  const [addKind, setAddKind] = useState<TargetKind>('shop');
  const [typeId, setTypeId] = useState('');
  const [typeShop, setTypeShop] = useState('');
  const shops = useQuery({ queryKey: ['shops'], queryFn: api.shops });
  const directory = useQuery({ queryKey: ['directory'], queryFn: api.directory });
  const people = useQuery({ queryKey: ['people'], queryFn: api.people });
  const groups = useQuery({ queryKey: ['rosters', 'groups'], queryFn: api.settings.groups, retry: false });
  const types = useQuery({
    queryKey: ['agreements', 'type-names'],
    queryFn: api.agreements.typeNames,
    retry: false,
  });

  const choices: Record<
    Exclude<TargetKind, 'everyone' | 'agreement_type'>,
    { id: string; name: string }[]
  > = {
    shop: shops.data ?? [],
    group: groups.data ?? [],
    business: directory.data ?? [],
    person: people.data ?? [],
  };
  const kinds: TargetKind[] = ['everyone', 'shop', 'group', 'business', 'person'];
  if (types.data?.length) kinds.push('agreement_type');

  function add(kind: TargetKind, targetId: string | null) {
    if (kind === 'everyone') return onChange([{ kind, id: null, name: 'Everyone' }]);
    if (kind === 'agreement_type') return;
    const item = choices[kind].find((c) => c.id === targetId);
    if (!item || value.some((t) => t.kind === kind && t.id === item.id)) return;
    onChange([...value.filter((t) => t.kind !== 'everyone'), { kind, id: item.id, name: item.name }]);
  }

  function addAgreementType() {
    const type = types.data?.find((t) => t.id === typeId);
    if (!type) return;
    const shop = (shops.data ?? []).find((s) => s.id === typeShop) ?? null;
    const shopRef = shop ? { id: shop.id, name: shop.name } : null;
    if (
      value.some(
        (t) =>
          t.kind === 'agreement_type' && t.id === type.id && (t.shop?.id ?? null) === (shopRef?.id ?? null),
      )
    )
      return;
    onChange([
      ...value.filter((t) => t.kind !== 'everyone'),
      { kind: 'agreement_type', id: type.id, name: type.name, shop: shopRef },
    ]);
    setTypeId('');
  }

  return (
    <fieldset className="field">
      <legend>{legend}</legend>
      {value.length ? (
        <ul className="audience">
          {value.map((t) => (
            <li key={`${t.kind}:${t.id}:${t.shop?.id ?? ''}`} className="tag">
              {audienceLabel(t)}
              <IconButton
                label={`Remove ${audienceLabel(t)}`}
                size="sm"
                onClick={() => onChange(value.filter((x) => x !== t))}
              >
                <X />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">Nobody yet.</p>
      )}
      <div className="row wrap" style={{ alignItems: 'flex-end' }}>
        <div className="field">
          <label htmlFor={`${id}-kind`}>Add</label>
          <select
            id={`${id}-kind`}
            className="select"
            value={addKind}
            onChange={(e) => setAddKind(e.target.value as TargetKind)}
          >
            {kinds.map((k) => (
              <option key={k} value={k}>
                {TARGET_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
        {addKind === 'everyone' ? (
          <Button onClick={() => add('everyone', null)}>Add everyone</Button>
        ) : addKind === 'agreement_type' ? (
          <>
            <div className="field">
              <label htmlFor={`${id}-type`}>Agreement type</label>
              <select
                id={`${id}-type`}
                className="select"
                value={typeId}
                onChange={(e) => setTypeId(e.target.value)}
              >
                <option value="">Choose…</option>
                {(types.data ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${id}-type-shop`}>At</label>
              <select
                id={`${id}-type-shop`}
                className="select"
                value={typeShop}
                onChange={(e) => setTypeShop(e.target.value)}
              >
                <option value="">Any shop</option>
                {(shops.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <Button disabled={!typeId} onClick={addAgreementType}>
              Add
            </Button>
          </>
        ) : (
          <div className="field">
            <label htmlFor={`${id}-target`}>{TARGET_LABELS[addKind]}</label>
            <select
              id={`${id}-target`}
              className="select"
              value=""
              onChange={(e) => add(addKind, e.target.value)}
            >
              <option value="">Choose…</option>
              {choices[addKind].map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
      {addKind === 'agreement_type' ? (
        <p className="hint">
          Businesses with an active agreement of this type, or one they've been asked to sign. For a task,
          tick “Also give it to people who join later” so businesses that get such an agreement later get it
          too.
        </p>
      ) : null}
    </fieldset>
  );
}
