import { useQuery } from '@tanstack/react-query';
import { Search as SearchIcon } from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { Avatar, EmptyState, Highlight, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { plural, shortTime } from '../lib/format';
import { useConversations } from '../lib/queries';

/** Full-text search across every conversation the user belongs to. */
export function SearchPage() {
  const [params] = useSearchParams();
  const q = params.get('q')?.trim() ?? '';
  const conversations = useConversations();
  const results = useQuery({
    queryKey: ['search', q],
    queryFn: () => api.conversations.search(q),
    enabled: q.length > 0,
  });
  const titleOf = (id: string) => conversations.data?.find((c) => c.id === id)?.title ?? 'Conversation';

  return (
    <div className="page narrow">
      <PageHeader
        eyebrow="Search"
        title={q ? `Results for "${q}"` : 'Search messages'}
        description={results.data ? plural(results.data.length, 'message') : 'Use the search bar above.'}
      />
      {results.isFetching ? <Spinner /> : null}
      {results.data && results.data.length === 0 ? (
        <div className="card">
          <EmptyState icon={<SearchIcon />} title="No messages found">
            <p>Try fewer or different words.</p>
          </EmptyState>
        </div>
      ) : null}
      {results.data?.length ? (
        <ul className="card list" style={{ padding: '0.5rem 1rem' }}>
          {results.data.map((m) => (
            <li key={m.id}>
              <Link
                to={`/messages/${m.conversationId}`}
                className="list-row"
                style={{ alignItems: 'flex-start' }}
              >
                <Avatar name={m.sender.name} size={2.25} />
                <span className="grow">
                  <span className="row spread">
                    <strong>
                      {m.sender.name} <span className="muted small">in {titleOf(m.conversationId)}</span>
                    </strong>
                    <span className="small muted">{shortTime(m.createdAt)}</span>
                  </span>
                  <span style={{ display: 'block' }}>
                    <Highlight text={m.body} query={q} />
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
