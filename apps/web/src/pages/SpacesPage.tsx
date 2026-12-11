import { dayLabel, SPACE_STATE_LABELS, type SpaceBoardDto, type SpaceState } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { Download, Printer } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { Button, EmptyState, PageHeader, Spinner, useToast } from '../components/ui';
import { api } from '../lib/api';
import { downloadText } from '../lib/download';
import { shortTime } from '../lib/format';
import { useShops } from '../lib/queries';
import { can, errorMessage } from '../lib/rostering';
import { useMe } from '../lib/session';

const STATE_CLASS: Record<SpaceState, string> = {
  free: 'space free',
  held: 'space held',
  leaving: 'space leaving',
  booked: 'space booked',
  out_of_use: 'space out',
};

/**
 * Each shop's spaces as they stand, and who comes and goes in a block: who's starting, who's
 * finishing or leaving, who asked to change, and who's waiting for a space.
 */
export function SpacesPage() {
  const id = useId();
  const me = useMe();
  const toast = useToast();
  const shops = useShops();
  const mine = (shops.data ?? []).filter(
    (s) => can(me, 'agreements.manage', s.id) || can(me, 'people.view_confidential', s.id),
  );
  const [shopId, setShopId] = useState('');
  const [blockId, setBlockId] = useState('');
  const [exporting, setExporting] = useState(false);
  useEffect(() => {
    if (!shopId && mine[0]) setShopId(mine[0].id);
  }, [shopId, mine]);
  const board = useQuery({
    queryKey: ['space-board', shopId, blockId],
    queryFn: () => api.agreements.spaceBoard(shopId, blockId || undefined),
    enabled: !!shopId,
  });

  async function exportCsv() {
    setExporting(true);
    try {
      const { fileName, csv } = await api.agreements.exportSpaceBoard(shopId, blockId || undefined);
      downloadText(fileName, csv);
    } catch (err) {
      toast(errorMessage(err, 'Could not export it.'), 'error');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow="Manage"
        title="Spaces"
        description="Each shop's spaces as they stand, who's coming and going in a block, and who's waiting for a space."
        actions={
          <>
            <Button icon={<Printer />} onClick={() => window.print()}>
              Print
            </Button>
            <Button icon={<Download />} busy={exporting} disabled={!shopId} onClick={() => void exportCsv()}>
              Bump-in and out CSV
            </Button>
          </>
        }
      />
      <div className="row wrap no-print" style={{ alignItems: 'flex-end' }}>
        <div className="field">
          <label htmlFor={`${id}-shop`}>Shop</label>
          <select
            id={`${id}-shop`}
            className="select"
            value={shopId}
            onChange={(e) => {
              setShopId(e.target.value);
              setBlockId('');
            }}
          >
            {mine.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        {board.data?.blocks.length ? (
          <div className="field">
            <label htmlFor={`${id}-block`}>Block</label>
            <select
              id={`${id}-block`}
              className="select"
              value={blockId || board.data.block?.id || ''}
              onChange={(e) => setBlockId(e.target.value)}
            >
              {board.data.blocks.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} · {dayLabel(b.startsOn)} – {dayLabel(b.endsOn)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
      </div>
      {!shopId || board.isPending ? (
        <Spinner />
      ) : board.isError ? (
        <p className="muted">{errorMessage(board.error, 'Could not load the spaces.')}</p>
      ) : (
        <Board board={board.data} />
      )}
    </div>
  );
}

function Board({ board: b }: { board: SpaceBoardDto }) {
  const counts: Record<string, number> = {};
  for (const s of b.spaces) counts[s.state] = (counts[s.state] ?? 0) + 1;
  return (
    <div className="stack" style={{ '--gap': '1.5rem' } as React.CSSProperties}>
      <section className="card stack" aria-labelledby="spaces-heading">
        <div className="card-header" style={{ marginBottom: 0 }}>
          <h2 id="spaces-heading">Spaces at {b.shop.name}</h2>
          <span className="small muted">
            {(['free', 'leaving', 'booked', 'held'] as const)
              .filter((s) => counts[s])
              .map((s) => `${counts[s]} ${SPACE_STATE_LABELS[s].toLowerCase()}`)
              .join(' · ')}
          </span>
        </div>
        {b.spaces.length === 0 ? (
          <EmptyState title="No spaces yet">Add them from Locations → Spaces.</EmptyState>
        ) : (
          <ul className="space-grid">
            {b.spaces.map((s) => (
              <li key={s.id} className={STATE_CLASS[s.state]}>
                <span className="space-label">{s.label}</span>
                <span className="small">{[s.kind, s.size].filter(Boolean).join(', ')}</span>
                <span className="space-state">{SPACE_STATE_LABELS[s.state]}</span>
                {s.holder ? (
                  <span className="small">
                    <Link to={`/businesses/${s.holder.business.id}`}>{s.holder.business.name}</Link>
                    {s.holder.endsOn ? `, until ${dayLabel(s.holder.endsOn)}` : ''}
                  </span>
                ) : null}
                {s.next ? (
                  <span className="small muted">
                    Then {s.next.business.name} from {dayLabel(s.next.startsOn)}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <p className="small muted">
          Leaving: the agreement ends in this block, or they said they're leaving after it.
        </p>
      </section>

      <div className="grid two-col">
        <section className="card stack" aria-labelledby="bump-in-heading">
          <h2 id="bump-in-heading">Bump-in{b.block ? `, ${b.block.name}` : ''}</h2>
          {b.bumpIn.length === 0 ? (
            <p className="muted">Nobody starting in this block.</p>
          ) : (
            <ul className="list">
              {b.bumpIn.map((m) => (
                <li key={`${m.business.id}:${m.startsOn}:${m.type}`} className="list-row">
                  <span className="grow">
                    <strong>{m.business.name}</strong>
                    <span className="small muted" style={{ display: 'block' }}>
                      {m.type}
                      {m.space ? `, ${m.space}` : ''}
                    </span>
                  </span>
                  <span className="small">{dayLabel(m.startsOn)}</span>
                  {m.signed ? null : <span className="pill pill-lemon">Not signed</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="card stack" aria-labelledby="bump-out-heading">
          <h2 id="bump-out-heading">Bump-out{b.block ? `, ${b.block.name}` : ''}</h2>
          {b.bumpOut.length === 0 ? (
            <p className="muted">Nobody finishing in this block.</p>
          ) : (
            <ul className="list">
              {b.bumpOut.map((m) => (
                <li key={`${m.business.id}:${m.endsOn}:${m.type}`} className="list-row">
                  <span className="grow">
                    <strong>{m.business.name}</strong>
                    <span className="small muted" style={{ display: 'block' }}>
                      {m.type}
                      {m.space ? `, ${m.space}` : ''}
                    </span>
                  </span>
                  <span className="small">{dayLabel(m.endsOn)}</span>
                  {m.leaving ? <span className="pill pill-danger">Leaving</span> : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {b.changes.length ? (
        <section className="card stack" aria-labelledby="changes-heading">
          <h2 id="changes-heading">Asked for a change</h2>
          <ul className="list">
            {b.changes.map((c) => (
              <li key={`${c.business.id}:${c.type}`} className="list-row">
                <span className="grow">
                  <strong>{c.business.name}</strong>{' '}
                  <span className="muted">
                    {c.type}
                    {c.space ? `, ${c.space}` : ''}
                  </span>
                  {c.note ? (
                    <span className="small" style={{ display: 'block' }}>
                      “{c.note}”
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="card stack no-print" aria-labelledby="waiting-heading">
        <div className="card-header" style={{ marginBottom: 0 }}>
          <h2 id="waiting-heading">Waiting for a space</h2>
          <Link to="/businesses/applications" className="small">
            Applications
          </Link>
        </div>
        {b.waiting.length === 0 ? (
          <p className="muted">Nobody on the waiting list for {b.shop.name}.</p>
        ) : (
          <ol className="list">
            {b.waiting.map((w) => (
              <li key={w.id} className="list-row">
                <span className="grow">
                  <strong>{w.businessName}</strong>
                  <span className="small muted" style={{ display: 'block' }}>
                    {w.contactName} · {w.email}
                    {w.type ? ` · wants ${w.type}` : ''}
                  </span>
                </span>
                <span className="small muted">Since {shortTime(w.since)}</span>
              </li>
            ))}
          </ol>
        )}
        <p className="small muted">Oldest first. Offer a space from Applications: accepting sets them up.</p>
      </section>
    </div>
  );
}
