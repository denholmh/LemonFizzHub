import { type BlockDto, dayLabel, type HoursRowDto, hoursLabel, type RosterDto } from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, Clock, Download, Pencil } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Button, Dialog, EmptyState, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { downloadText } from '../../lib/download';
import { can, errorMessage, percent, rosterKeys, today, useBlocks } from '../../lib/rostering';
import { useMe } from '../../lib/session';
import { AgreementHoursButton, BlockRenewals, BlockRent } from '../agreements/Agreements';

/** The block covering today, else the next one, else the latest. */
export function currentBlock(blocks: BlockDto[]): BlockDto | undefined {
  const t = today();
  return (
    blocks.find((b) => b.startsOn <= t && b.endsOn >= t) ??
    blocks.find((b) => b.startsOn > t) ??
    blocks[blocks.length - 1]
  );
}

export const blockLabel = (b: BlockDto) => `${b.name} · ${dayLabel(b.startsOn)} – ${dayLabel(b.endsOn)}`;

export function HoursTab({ roster }: { roster: RosterDto }) {
  const me = useMe();
  const shopId = roster.shop?.id;
  const blocks = useBlocks(shopId);
  const [blockId, setBlockId] = useState<string | null>(null);
  const [editing, setEditing] = useState<HoursRowDto | null>(null);
  const block = (blocks.data ?? []).find((b) => b.id === blockId) ?? currentBlock(blocks.data ?? []);
  const report = useQuery({
    queryKey: rosterKeys.hours(block?.id ?? ''),
    queryFn: () => api.hours.report(block?.id ?? ''),
    enabled: !!block,
  });
  const canEdit = can(me, 'hours.manage', shopId ?? null);
  const toast = useToast();
  const [exporting, setExporting] = useState(false);

  async function exportHours() {
    if (!block) return;
    setExporting(true);
    try {
      const { fileName, csv } = await api.hours.export(block.id);
      downloadText(fileName, csv);
    } catch (err) {
      toast(errorMessage(err, 'Could not export the hours.'), 'error');
    } finally {
      setExporting(false);
    }
  }

  if (!shopId) {
    return (
      <div className="card">
        <EmptyState icon={<Clock />} title="Hours are counted per shop">
          <p>
            Shifts on this roster that are worked at a shop count towards that shop's hours. Open the shop's
            roster to see them.
          </p>
        </EmptyState>
      </div>
    );
  }
  if (blocks.isPending) return <Spinner />;
  if (!block) {
    return (
      <div className="card">
        <EmptyState icon={<Clock />} title="No blocks at this shop yet">
          <p>Add a block in Settings to start tracking required hours.</p>
        </EmptyState>
      </div>
    );
  }

  const rows = report.data?.rows ?? [];
  const totals = rows.reduce(
    (t, r) => ({
      required: t.required + (r.requiredMinutes ?? 0),
      allocated: t.allocated + r.allocatedMinutes,
      completed: t.completed + r.completedMinutes,
      draft: t.draft + r.draftMinutes,
    }),
    { required: 0, allocated: 0, completed: 0, draft: 0 },
  );
  const short = rows.filter(
    (r) => r.requiredMinutes && r.allocatedMinutes + r.completedMinutes + r.draftMinutes < r.requiredMinutes,
  );

  return (
    <section className="stack" aria-label="Hours">
      <div className="row wrap spread">
        <div className="field" style={{ minWidth: '20rem' }}>
          <label htmlFor="block-pick">Block</label>
          <select
            id="block-pick"
            className="select"
            value={block.id}
            onChange={(e) => setBlockId(e.target.value)}
          >
            {(blocks.data ?? []).map((b) => (
              <option key={b.id} value={b.id}>
                {blockLabel(b)}
              </option>
            ))}
          </select>
        </div>
        <span className="row wrap" style={{ alignItems: 'center' }}>
          {block.renewalDeadline ? (
            <span className="pill pill-lemon">Renewal decisions due {dayLabel(block.renewalDeadline)}</span>
          ) : null}
          <AgreementHoursButton shopId={shopId} block={block} />
          <Button icon={<Download />} busy={exporting} onClick={() => void exportHours()}>
            Export CSV
          </Button>
        </span>
      </div>
      <BlockRent shopId={shopId} block={block} />
      <BlockRenewals shopId={shopId} block={block} />

      <div className="grid stats">
        <Stat label="Required" value={hoursLabel(totals.required)} />
        <Stat label="Completed" value={hoursLabel(totals.completed)} />
        <Stat label="Rostered ahead" value={hoursLabel(totals.allocated)} />
        <Stat label="In drafts" value={hoursLabel(totals.draft)} />
      </div>

      {short.length ? (
        <div className="callout">
          <CircleAlert aria-hidden />
          <span>
            {short.length === 1 ? '1 business is' : `${short.length} businesses are`} short of their required
            hours for this block, counting drafts.
          </span>
        </div>
      ) : null}

      <div className="card table-wrap" style={{ padding: '0.25rem 0.5rem' }}>
        {report.isPending ? (
          <Spinner />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Required</th>
                <th scope="col">Completed</th>
                <th scope="col">Rostered ahead</th>
                <th scope="col">Drafts</th>
                <th scope="col" style={{ width: '28%' }}>
                  Progress
                </th>
                {canEdit ? (
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const done = percent(r.completedMinutes, r.requiredMinutes);
                const ahead = percent(r.completedMinutes + r.allocatedMinutes, r.requiredMinutes) - done;
                const draft =
                  percent(r.completedMinutes + r.allocatedMinutes + r.draftMinutes, r.requiredMinutes) -
                  done -
                  ahead;
                return (
                  <tr key={r.business.id}>
                    <td>
                      <strong>{r.business.name}</strong>
                      {r.note ? (
                        <span className="small muted" style={{ display: 'block' }}>
                          {r.note}
                        </span>
                      ) : null}
                    </td>
                    <td>
                      {r.requiredMinutes === null ? (
                        <span className="muted">Not set</span>
                      ) : (
                        hoursLabel(r.requiredMinutes)
                      )}
                    </td>
                    <td>{hoursLabel(r.completedMinutes)}</td>
                    <td>{hoursLabel(r.allocatedMinutes)}</td>
                    <td>{r.draftMinutes ? hoursLabel(r.draftMinutes) : <span className="muted">–</span>}</td>
                    <td>
                      {r.requiredMinutes ? (
                        <div
                          className="progress"
                          role="img"
                          aria-label={`${done}% completed, ${done + ahead}% including rostered shifts`}
                        >
                          <span className="done" style={{ width: `${done}%` }} />
                          <span className="ahead" style={{ width: `${ahead}%` }} />
                          <span className="draft" style={{ width: `${draft}%` }} />
                        </div>
                      ) : null}
                    </td>
                    {canEdit ? (
                      <td style={{ textAlign: 'right' }}>
                        <Button size="sm" icon={<Pencil />} onClick={() => setEditing(r)}>
                          Required
                        </Button>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {report.data && rows.length === 0 ? (
          <EmptyState title="No businesses trade at this shop yet" />
        ) : null}
      </div>
      <p className="hint">
        Completed counts published shifts that have started. Hours worked at one shop can be credited to
        another from the shift. Required hours can be worked out from agreements, and changed by hand.
      </p>

      <CommitmentDialog block={block} row={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card stat">
      <div>
        <div className="stat-value">{value}</div>
        <div className="stat-label">{label}</div>
      </div>
    </div>
  );
}

function CommitmentDialog({
  block,
  row,
  onClose,
}: {
  block: BlockDto;
  row: HoursRowDto | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [hours, setHours] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!row) return;
    setHours(row.requiredMinutes === null ? '' : String(row.requiredMinutes / 60));
    setNote(row.note ?? '');
    setError(null);
  }, [row]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!row) return;
    setBusy(true);
    setError(null);
    try {
      const report = await api.hours.setCommitment({
        blockId: block.id,
        businessId: row.business.id,
        requiredHours: Number(hours),
        note: note || null,
      });
      queryClient.setQueryData(rosterKeys.hours(block.id), report);
      toast(`Required hours for ${row.business.name} saved`);
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the hours.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={!!row}
      onClose={onClose}
      title={row ? `${row.business.name}: required hours` : ''}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="commitment-form" variant="primary" busy={busy}>
            Save
          </Button>
        </>
      }
    >
      <form id="commitment-form" className="stack" onSubmit={save}>
        <p className="muted">{blockLabel(block)}</p>
        <div className="field">
          <label htmlFor="commitment-hours">Hours required in this block</label>
          <input
            id="commitment-hours"
            className="input"
            type="number"
            min={0}
            max={2000}
            step={0.25}
            required
            value={hours}
            onChange={(e) => setHours(e.target.value)}
          />
          <span className="hint">Rounded to the nearest quarter hour.</span>
        </div>
        <div className="field">
          <label htmlFor="commitment-note">
            Note <span className="muted">(optional)</span>
          </label>
          <input
            id="commitment-note"
            className="input"
            maxLength={300}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Reduced while on leave in January"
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
