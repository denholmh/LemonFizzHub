import { ScrollView } from 'react-native';
import { Card, Heading, Muted } from '../../../components/ui';
import { useMe } from '../../../lib/session';

/** Placeholder until the rostering phase ships (see docs/rostering.md). */
export default function Shifts() {
  const me = useMe();
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
      <Heading>{me.isAdmin ? 'Roster' : 'My shifts'}</Heading>
      <Card>
        {me.isAdmin ? (
          <Muted>
            Coming next: shop and event rosters, gaps and hours at a glance, AI-suggested drafts to review and
            publish, and swap and cover approvals.
          </Muted>
        ) : (
          <Muted>
            Coming next: all your shifts across every shop in one list, open shifts you can claim, and swap or
            cover requests. Your availability is entered once and used for every roster.
          </Muted>
        )}
      </Card>
    </ScrollView>
  );
}
