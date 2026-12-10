import { AUDIENCE_LABELS, type AudienceDto, type AudienceKind } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useId, useState } from 'react';
import { api } from '../lib/api';
import { Button, IconButton } from './ui';

export type AudienceTarget = { kind: AudienceKind; id: string | null; name: string };

const SUFFIX: Partial<Record<AudienceKind, string>> = {
  business: ' (business)',
  shop: ' (shop)',
  group: ' (group)',
};

export const audienceLabel = (t: AudienceTarget) =>
  t.kind === 'everyone' ? 'Everyone' : `${t.name}${SUFFIX[t.kind] ?? ''}`;

/** Words for a saved audience: "Blackwood (shop), Hills Honey Co (business)". */
export function audienceWords(audience: AudienceDto[]): string {
  return audience
    .map((t) => (t.target ? `${t.target.name}${SUFFIX[t.kind] ?? ''}` : AUDIENCE_LABELS[t.kind]))
    .join(', ');
}

/** Choose who something goes to: everyone, shops, groups, businesses or people. */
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
  const [addKind, setAddKind] = useState<AudienceKind>('shop');
  const shops = useQuery({ queryKey: ['shops'], queryFn: api.shops });
  const directory = useQuery({ queryKey: ['directory'], queryFn: api.directory });
  const people = useQuery({ queryKey: ['people'], queryFn: api.people });
  const groups = useQuery({ queryKey: ['rosters', 'groups'], queryFn: api.settings.groups, retry: false });

  const choices: Record<Exclude<AudienceKind, 'everyone'>, { id: string; name: string }[]> = {
    shop: shops.data ?? [],
    group: groups.data ?? [],
    business: directory.data ?? [],
    person: people.data ?? [],
  };

  function add(kind: AudienceKind, targetId: string | null) {
    if (kind === 'everyone') return onChange([{ kind, id: null, name: 'Everyone' }]);
    const item = choices[kind].find((c) => c.id === targetId);
    if (!item || value.some((t) => t.kind === kind && t.id === item.id)) return;
    onChange([...value.filter((t) => t.kind !== 'everyone'), { kind, id: item.id, name: item.name }]);
  }

  return (
    <fieldset className="field">
      <legend>{legend}</legend>
      {value.length ? (
        <ul className="audience">
          {value.map((t) => (
            <li key={`${t.kind}:${t.id}`} className="tag">
              {audienceLabel(t)}
              <IconButton
                label={`Remove ${t.name}`}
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
            onChange={(e) => setAddKind(e.target.value as AudienceKind)}
          >
            {(['everyone', 'shop', 'group', 'business', 'person'] as const).map((k) => (
              <option key={k} value={k}>
                {AUDIENCE_LABELS[k]}
              </option>
            ))}
          </select>
        </div>
        {addKind === 'everyone' ? (
          <Button onClick={() => add('everyone', null)}>Add everyone</Button>
        ) : (
          <div className="field">
            <label htmlFor={`${id}-target`}>{AUDIENCE_LABELS[addKind]}</label>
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
    </fieldset>
  );
}
