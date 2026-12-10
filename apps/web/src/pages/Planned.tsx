import { CircleCheck, Sparkles } from 'lucide-react';
import { PageHeader } from '../components/ui';

const AREAS = {
  announcements: {
    title: 'Announcements',
    intro: 'Send updates to everyone, a shop, or a group, and see who has read them.',
    features: [
      'Target all vendors, one shop, or a group',
      'Push notification and email',
      'Read receipts and reminders for anyone who has not read it',
      'Pin important updates to the top of Home',
    ],
  },
  knowledge: {
    title: 'Knowledge Hub',
    intro: 'Procedures, policies and training in one searchable place.',
    features: [
      'Categories for opening and closing, sales, policies and training',
      'Show articles to everyone, a shop, or a group',
      'Attach documents and photos',
      'Ask vendors to confirm they have read key policies',
    ],
  },
} as const;

export function PlannedPage({ area }: { area: keyof typeof AREAS }) {
  const { title, intro, features } = AREAS[area];
  return (
    <div className="page narrow">
      <PageHeader title={title} description={intro} />
      <section className="card stack">
        <span className="pill pill-lemon" style={{ alignSelf: 'flex-start' }}>
          <Sparkles aria-hidden /> Coming in the next phase
        </span>
        <ul className="feature-list">
          {features.map((f) => (
            <li key={f} className="feature">
              <CircleCheck aria-hidden />
              <span>{f}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
