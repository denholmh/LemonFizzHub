import {
  type AcceptResultDto,
  type AgreementDto,
  type ApplicationDto,
  type ApplyOptionsDto,
  type AuditPageDto,
  type AuthResponse,
  addDays,
  type BusinessDetailDto,
  type DashboardDto,
  todayIn,
} from '@lemonfizz/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applications, notifications } from '../src/db/schema';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

const today = todayIn('Australia/Adelaide');
let env: TestEnv;
let claire: AuthResponse;
let jane: AuthResponse;
let options: ApplyOptionsDto;
let stall: { id: string; name: string };
const as = (who: AuthResponse) => ({ token: who.accessToken });
const shop = (name: string) => options.shops.find((s) => s.name === name)?.id ?? '';
const APPLY = {
  businessName: 'Saltwater Soapery',
  craft: 'Handmade soap',
  contactName: 'Sal Waters',
  email: 'Sal@example.com',
  phone: '0400 111 222',
  links: 'instagram.com/saltwatersoap',
  message: "We'd love a shelf before Christmas.",
};

beforeAll(async () => {
  env = await startTestEnv();
  [claire, jane] = await Promise.all([signIn(env, 'claire@example.com'), signIn(env, 'jane@example.com')]);
  stall = (
    await api<{ id: string; name: string }>(env, 'POST', '/agreement-types', {
      ...as(claire),
      body: { name: 'Stall', priceCents: 5000, frequency: 'week', minutesPerWeek: 240 },
    })
  ).body;
  options = (await api<ApplyOptionsDto>(env, 'GET', '/apply/options')).body;
});
afterAll(async () => {
  await env.close();
});

describe('applications', () => {
  it('offers the open shops and kinds of agreement to anyone, by name', () => {
    expect(options.shops.map((s) => s.name)).toEqual(['Blackwood', 'Christies Beach', 'Mount Barker']);
    expect(options.agreementTypes).toEqual([{ id: stall.id, name: 'Stall' }]);
  });

  it('takes an application without a sign-in, tells the team and thanks the applicant', async () => {
    expect(
      (await api(env, 'POST', '/applications', { body: { ...APPLY, email: 'not-an-email' } })).status,
    ).toBe(400);
    const res = await api(env, 'POST', '/applications', {
      body: {
        ...APPLY,
        shopIds: [shop('Blackwood')],
        agreementTypeId: stall.id,
        startsOn: addDays(today, 14),
      },
    });
    expect(res.status).toBe(202);
    expect(env.mailer.lastTo('sal@example.com')?.subject).toBe('Thanks for applying to Lemon Fizz');
    await waitFor(async () =>
      (await env.ctx.db.select().from(notifications).where(eq(notifications.userId, claire.user.id))).some(
        (n) => n.type === 'application.received' && n.title === 'New application: Saltwater Soapery',
      ),
    );
    // A bot filling the hidden field is thanked and forgotten.
    expect(
      (await api(env, 'POST', '/applications', { body: { ...APPLY, website: 'spam.example' } })).status,
    ).toBe(202);
    const stored = await env.ctx.db.select().from(applications);
    expect(stored).toHaveLength(1);
  });

  it('is for admins who manage people', async () => {
    expect((await api(env, 'GET', '/applications', as(jane))).status).toBe(403);
    const list = (await api<ApplicationDto[]>(env, 'GET', '/applications', as(claire))).body;
    expect(list).toEqual([
      expect.objectContaining({
        businessName: 'Saltwater Soapery',
        email: 'sal@example.com',
        shops: [{ id: shop('Blackwood'), name: 'Blackwood' }],
        agreementType: { id: stall.id, name: 'Stall' },
        status: 'new',
      }),
    ]);
    expect((await api<DashboardDto>(env, 'GET', '/dashboard', as(claire))).body.applications).toBe(1);
  });

  it('sets the business up when accepted: business, login, agreement to sign', async () => {
    const [app] = (await api<ApplicationDto[]>(env, 'GET', '/applications', as(claire))).body;
    if (!app) throw new Error('no application');
    const accepted = await api<AcceptResultDto>(env, 'POST', `/applications/${app.id}/accept`, {
      ...as(claire),
      body: {
        name: app.businessName,
        craft: app.craft,
        shopIds: [shop('Blackwood')],
        contactName: app.contactName,
        email: app.email,
        agreement: {
          shopId: shop('Blackwood'),
          typeId: stall.id,
          startsOn: addDays(today, 14),
          askToSign: true,
        },
      },
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body.steps.map((s) => [s.step, s.ok])).toEqual([
      ['Added Saltwater Soapery', true],
      ['Gave Sal Waters a login', true],
      ['Drafted their agreement', true],
      ['Asked them to sign it', true],
    ]);
    expect(accepted.body.application).toMatchObject({
      status: 'accepted',
      business: { name: 'Saltwater Soapery' },
      decidedBy: { name: expect.any(String) },
    });
    const business = (
      await api<BusinessDetailDto>(env, 'GET', `/businesses/${accepted.body.business.id}`, as(claire))
    ).body;
    expect(business).toMatchObject({
      status: 'upcoming',
      shops: [expect.objectContaining({ name: 'Blackwood' })],
    });
    expect(business.people.map((p) => p.email)).toEqual(['sal@example.com']);
    const [agreement] = (
      await api<AgreementDto[]>(env, 'GET', `/businesses/${business.id}/agreements`, as(claire))
    ).body;
    expect(agreement).toMatchObject({ status: 'draft', type: { name: 'Stall' } });
    expect(agreement?.signature.requestedAt).not.toBeNull();

    // Done once.
    expect(
      (
        await api(env, 'POST', `/applications/${app.id}/accept`, {
          ...as(claire),
          body: { ...accepted.body, name: 'x' },
        })
      ).status,
    ).toBeGreaterThanOrEqual(400);
    const events = (
      await api<AuditPageDto>(env, 'GET', '/admin/audit?action=application.accepted', as(claire))
    ).body.events;
    expect(events[0]?.summary).toBe("Accepted Saltwater Soapery's application");
  });

  it('declines, emailing a note when given', async () => {
    await api(env, 'POST', '/applications', {
      body: { ...APPLY, businessName: 'Second Try Co', email: 'two@example.com' },
    });
    const [app] = (await api<ApplicationDto[]>(env, 'GET', '/applications', as(claire))).body;
    if (!app) throw new Error('no application');
    expect(
      (await api(env, 'POST', `/applications/${app.id}/decline`, { ...as(jane), body: {} })).status,
    ).toBe(403);
    const declined = await api<ApplicationDto>(env, 'POST', `/applications/${app.id}/decline`, {
      ...as(claire),
      body: { message: "We're full for now.\n\nPlease apply again in the new year." },
    });
    expect(declined.body.status).toBe('declined');
    const mail = env.mailer.lastTo('two@example.com');
    expect(mail?.subject).toBe('Your application to Lemon Fizz');
    expect(mail?.text).toContain('Please apply again in the new year.');
    const all = (await api<ApplicationDto[]>(env, 'GET', '/applications?status=all', as(claire))).body;
    expect(all.map((a) => a.status).sort()).toEqual(['accepted', 'declined']);
  });
});
