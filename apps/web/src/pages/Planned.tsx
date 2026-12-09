const AREAS = {
  shifts: {
    title: 'My shifts',
    body: 'All your allocated shifts across every roster in one place, with acknowledgement, availability, and the "Unable to work this shift" options (swap, own replacement, paid cover, Lemon Fizz cover).',
  },
  rosters: {
    title: 'Rosters',
    body: 'Shop rosters plus any extra rosters you create (workshops, events, bump-ins, training). AI-assisted drafts, conflict detection across all rosters, hours per shop and block, and publish with notifications.',
  },
  knowledge: {
    title: 'Knowledge Hub',
    body: 'Procedures, policies and training, organised by category and restricted to the right groups and shops.',
  },
  admin: {
    title: 'Admin',
    body: 'Admin roles and permissions (per shop), shops, rosters, blocks, agreement types and groups. The API for roles and permissions is already live.',
  },
} as const;

export function PlannedPage({ area }: { area: keyof typeof AREAS }) {
  const { title, body } = AREAS[area];
  return (
    <div className="page">
      <h1>{title}</h1>
      <section className="card">
        <p>
          <strong>Coming soon.</strong> {body}
        </p>
        <p className="muted">See docs/08-roadmap.md for when this lands.</p>
      </section>
    </div>
  );
}
