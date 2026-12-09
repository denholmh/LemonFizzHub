import { CircleCheck, Sparkles } from 'lucide-react';
import { PageHeader } from '../components/ui';

const AREAS = {
  shifts: {
    title: 'My shifts',
    intro: 'Every shift you have across all shops and event rosters, in one list.',
    features: [
      'Acknowledge new and changed shifts',
      'Claim open shifts on rosters you can access',
      'Ask to swap, or offer a shift, for admin approval',
      'Enter availability once and it applies to every roster',
      'Contracted hours per shop, and how many you have worked',
      'Shift reminders and roster changes on your phone',
    ],
  },
  rosters: {
    title: 'Rosters',
    intro: 'One roster per shop, plus any extra rosters you create, all sharing the same availability.',
    features: [
      'Extra rosters for workshops, events, bump-ins and training',
      'Choose who can see and claim from each roster',
      'Conflicts detected across every roster automatically',
      'Hours tracked per shop, with an override for which shop a shift counts towards',
      'AI-assisted drafts that respect availability and fair share of hours',
      'Review, adjust and publish, with notifications to everyone affected',
    ],
  },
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
