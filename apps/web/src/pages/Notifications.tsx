import { useQueryClient } from '@tanstack/react-query';
import { Bell, CheckCheck } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { notificationTarget } from '../components/Layout';
import { Button, EmptyState, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { relative } from '../lib/format';
import { useNotifications, useUnreadNotifications } from '../lib/queries';

export function NotificationsPage() {
  const notifications = useNotifications();
  const unread = useUnreadNotifications();
  const queryClient = useQueryClient();
  const [onlyUnread, setOnlyUnread] = useState(false);
  const list = (notifications.data ?? []).filter((n) => !onlyUnread || !n.readAt);

  async function markAll() {
    await api.notifications.markAllRead();
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
  }
  async function markRead(id: string) {
    await api.notifications.markRead(id);
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
  }

  return (
    <div className="page narrow">
      <PageHeader
        title="Notifications"
        description="Roster changes, cover requests, announcements and reminders. Chat messages stay in Messages."
        actions={
          unread ? (
            <Button icon={<CheckCheck />} onClick={() => void markAll()}>
              Mark all read
            </Button>
          ) : null
        }
      />
      <fieldset className="segmented" aria-label="Show">
        <button type="button" aria-pressed={!onlyUnread} onClick={() => setOnlyUnread(false)}>
          All
        </button>
        <button type="button" aria-pressed={onlyUnread} onClick={() => setOnlyUnread(true)}>
          Unread {unread ? `(${unread})` : ''}
        </button>
      </fieldset>
      <section className="card" style={{ padding: 0, overflow: 'hidden' }} aria-label="Notification list">
        {notifications.isPending ? <Spinner /> : null}
        {notifications.data && list.length === 0 ? (
          <EmptyState icon={<Bell />} title={onlyUnread ? 'Nothing unread' : 'No notifications yet'} />
        ) : null}
        {list.map((n) => (
          <div
            key={n.id}
            className={n.readAt ? 'notification' : 'notification unread'}
            style={{ cursor: 'default' }}
          >
            <span className="notification-icon" aria-hidden="true">
              <Bell />
            </span>
            <span className="grow">
              <Link to={notificationTarget(n)} onClick={() => !n.readAt && void markRead(n.id)}>
                <strong>{n.title}</strong>
              </Link>
              <span style={{ display: 'block' }}>{n.body}</span>
              <span className="small muted">{relative(n.createdAt)}</span>
            </span>
            {!n.readAt ? (
              <Button size="sm" variant="ghost" onClick={() => void markRead(n.id)}>
                Mark read
              </Button>
            ) : null}
          </div>
        ))}
      </section>
    </div>
  );
}
