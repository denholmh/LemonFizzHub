import {
  BUSINESS_STATUS_LABELS,
  type BusinessStatus,
  type BusinessSummaryDto,
  hasPermission,
} from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import {
  Briefcase,
  ChevronRight,
  Download,
  FileSignature,
  FileSpreadsheet,
  Inbox,
  Lock,
  Plus,
  Search,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Avatar, Button, EmptyState, PageHeader, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { downloadText } from '../../lib/download';
import { plural } from '../../lib/format';
import { useMe } from '../../lib/session';
import { AgreementTypesDialog } from '../agreements/Agreements';
import { BusinessDialog } from './BusinessDialog';
import { businessKeys, managesBusinesses, STATUS_PILL } from './common';
import { ImportDialog } from './ImportDialog';

type StatusFilter = 'current' | BusinessStatus | 'all';
const FILTERS: [StatusFilter, string][] = [
  ['current', 'Current'],
  ['upcoming', BUSINESS_STATUS_LABELS.upcoming],
  ['inactive', BUSINESS_STATUS_LABELS.inactive],
  ['former', BUSINESS_STATUS_LABELS.former],
  ['all', 'All'],
];

const matchesStatus = (b: BusinessSummaryDto, f: StatusFilter) =>
  f === 'all' ? true : f === 'current' ? b.status === 'active' || b.status === 'upcoming' : b.status === f;

function matchesQuery(b: BusinessSummaryDto, q: string) {
  return [b.name, b.craft ?? '', ...b.shops.map((s) => s.name), ...b.people.map((p) => p.name)]
    .join(' ')
    .toLowerCase()
    .includes(q);
}

/** Every business an admin manages, with where it trades and who belongs to it. */
export function BusinessesPage() {
  const me = useMe();
  const navigate = useNavigate();
  const allowed = managesBusinesses(me);
  const list = useQuery({ queryKey: businessKeys.list(), queryFn: api.businesses.list, enabled: allowed });
  const waiting = useQuery({
    queryKey: ['applications', 'new'],
    queryFn: () => api.applications.list('new'),
    enabled: allowed,
  });
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('current');
  const [shop, setShop] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [typesOpen, setTypesOpen] = useState(false);
  const canTypes = hasPermission(me.permissions, me.isOwner, 'settings.manage', null);
  const toast = useToast();

  async function exportList() {
    setExporting(true);
    try {
      const { fileName, csv } = await api.businesses.export();
      downloadText(fileName, csv);
    } catch {
      toast('Could not export the businesses', 'error');
    } finally {
      setExporting(false);
    }
  }
  const canImport = hasPermission(me.permissions, me.isOwner, 'people.manage', null);

  const shops = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of list.data ?? []) for (const s of b.shops) map.set(s.id, s.name);
    return [...map].sort((a, b) => a[1].localeCompare(b[1]));
  }, [list.data]);

  if (!allowed) {
    return (
      <div className="page narrow">
        <div className="card">
          <EmptyState icon={<Lock />} title="Only admins who manage vendors can see business records" />
        </div>
      </div>
    );
  }

  const q = query.trim().toLowerCase();
  const shown = (list.data ?? []).filter(
    (b) =>
      matchesStatus(b, status) && (!shop || b.shops.some((s) => s.id === shop)) && (!q || matchesQuery(b, q)),
  );
  const counts = Object.fromEntries(
    FILTERS.map(([f]) => [f, (list.data ?? []).filter((b) => matchesStatus(b, f)).length]),
  ) as Record<StatusFilter, number>;

  return (
    <div className="page">
      <PageHeader
        eyebrow="Manage"
        title="Businesses"
        description="Every vendor business: where it trades, who signs in for it, and its status. Shops and people set here decide shop chats, rosters and the directory."
        actions={
          <>
            <Link to="/businesses/applications" className="btn btn-secondary">
              <Inbox aria-hidden /> Applications
              {waiting.data?.length ? <span className="pill pill-lemon">{waiting.data.length}</span> : null}
            </Link>
            {canTypes ? (
              <Button icon={<FileSignature />} onClick={() => setTypesOpen(true)}>
                Agreement types
              </Button>
            ) : null}
            <Button icon={<Download />} busy={exporting} onClick={() => void exportList()}>
              Export
            </Button>
            {canImport ? (
              <Button icon={<FileSpreadsheet />} onClick={() => setImporting(true)}>
                Import from a spreadsheet
              </Button>
            ) : null}
            <Button variant="primary" icon={<Plus />} onClick={() => setAdding(true)}>
              Add business
            </Button>
          </>
        }
      />

      <div className="row wrap" style={{ '--gap': '1rem' } as React.CSSProperties}>
        <div className="input-icon grow" style={{ minWidth: '16rem', maxWidth: '26rem' }}>
          <Search aria-hidden />
          <label htmlFor="biz-search" className="visually-hidden">
            Search businesses
          </label>
          <input
            id="biz-search"
            className="input"
            placeholder="Search by business, craft, shop or person"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <fieldset className="chips" aria-label="Filter by status">
          {FILTERS.map(([f, label]) => (
            <button
              key={f}
              type="button"
              className="chip"
              aria-pressed={status === f}
              onClick={() => setStatus(f)}
            >
              {label} <span className="muted">{counts[f]}</span>
            </button>
          ))}
        </fieldset>
      </div>
      {shops.length > 1 ? (
        <fieldset className="chips" aria-label="Filter by shop">
          <button type="button" className="chip" aria-pressed={shop === null} onClick={() => setShop(null)}>
            All shops
          </button>
          {shops.map(([id, name]) => (
            <button
              key={id}
              type="button"
              className="chip"
              aria-pressed={shop === id}
              onClick={() => setShop(id)}
            >
              {name}
            </button>
          ))}
        </fieldset>
      ) : null}
      <p className="small muted" aria-live="polite">
        {plural(shown.length, 'business')}
      </p>

      {list.isPending ? (
        <Spinner />
      ) : (
        <div className="card table-wrap" style={{ padding: '0.25rem 0.5rem' }}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Shops</th>
                <th scope="col">People</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="visually-hidden">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((b) => (
                <tr key={b.id} className="clickable-row" onClick={() => navigate(`/businesses/${b.id}`)}>
                  <td>
                    <div className="row" style={{ '--gap': '0.75rem' } as React.CSSProperties}>
                      <Avatar name={b.name} size={2.25} />
                      <div style={{ minWidth: 0 }}>
                        <Link
                          to={`/businesses/${b.id}`}
                          onClick={(e) => e.stopPropagation()}
                          style={{ fontWeight: 650, display: 'block' }}
                        >
                          {b.name}
                        </Link>
                        {b.craft ? <span className="small muted">{b.craft}</span> : null}
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="row wrap" style={{ '--gap': '0.3rem' } as React.CSSProperties}>
                      {b.shops.length ? (
                        b.shops.map((s) => (
                          <span key={s.id} className="tag">
                            {s.name}
                          </span>
                        ))
                      ) : (
                        <span className="small muted">No shops</span>
                      )}
                    </div>
                  </td>
                  <td className="small">
                    {b.people.length === 0 ? (
                      <span className="tag danger">No one yet</span>
                    ) : (
                      <>
                        {b.people[0]?.name}
                        {b.people.length > 1 ? <span className="muted"> +{b.people.length - 1}</span> : null}
                      </>
                    )}
                  </td>
                  <td>
                    <span className={STATUS_PILL[b.status]}>{BUSINESS_STATUS_LABELS[b.status]}</span>
                  </td>
                  <td style={{ textAlign: 'right', width: '2rem' }}>
                    <ChevronRight aria-hidden className="muted" style={{ width: '1.1rem' }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {shown.length === 0 ? (
            <EmptyState
              icon={<Briefcase />}
              title={list.data?.length ? 'No businesses match' : 'No businesses yet'}
            >
              {list.data?.length ? null : (
                <p>Add the first business to start rostering and inviting its people.</p>
              )}
            </EmptyState>
          ) : null}
        </div>
      )}
      <BusinessDialog open={adding} onClose={() => setAdding(false)} />
      <ImportDialog open={importing} onClose={() => setImporting(false)} />
      {canTypes ? <AgreementTypesDialog open={typesOpen} onClose={() => setTypesOpen(false)} /> : null}
    </div>
  );
}
