import type { RosterDto } from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { Button, Dialog, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { errorMessage, rosterKeys } from '../../lib/rostering';

/** Creates a custom roster (workshops, markets, events) or edits one's details. */
export function RosterDialog({
  open,
  roster,
  onClose,
  onSaved,
}: {
  open: boolean;
  roster: RosterDto | null;
  onClose: () => void;
  onSaved: (r: RosterDto) => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [venue, setVenue] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(roster?.name ?? '');
    setVenue(roster?.venue ?? '');
    setDescription(roster?.description ?? '');
    setError(null);
  }, [open, roster]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = {
        name,
        kind: roster?.kind ?? ('custom' as const),
        shopId: roster?.shop?.id ?? null,
        venue: venue || null,
        description: description || null,
      };
      const saved = roster ? await api.rosters.update(roster.id, body) : await api.rosters.create(body);
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      toast(roster ? 'Roster updated' : `${saved.name} created. Now choose who can see it.`);
      onSaved(saved);
    } catch (err) {
      setError(errorMessage(err, 'Could not save the roster.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={roster ? `Edit ${roster.name}` : 'New custom roster'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="roster-form" variant="primary" busy={busy}>
            {roster ? 'Save' : 'Create roster'}
          </Button>
        </>
      }
    >
      <form id="roster-form" className="stack" onSubmit={save}>
        {!roster ? (
          <p className="muted">
            For work that isn't a shop's trading hours: workshops, markets, events or bump-ins. Each shop
            already has its own roster.
          </p>
        ) : null}
        <div className="field">
          <label htmlFor="roster-name">Name</label>
          <input
            id="roster-name"
            className="input"
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Workshops & events"
          />
        </div>
        <div className="field">
          <label htmlFor="roster-venue">
            Venue <span className="muted">(optional)</span>
          </label>
          <input
            id="roster-venue"
            className="input"
            maxLength={200}
            value={venue}
            onChange={(e) => setVenue(e.target.value)}
            placeholder="e.g. Various, or the market's name"
          />
        </div>
        <div className="field">
          <label htmlFor="roster-description">
            Description <span className="muted">(optional)</span>
          </label>
          <textarea
            id="roster-description"
            className="textarea"
            rows={2}
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
