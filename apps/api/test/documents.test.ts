import {
  type AttachmentDto,
  type AuditPageDto,
  type AuthResponse,
  addDays,
  type BusinessDocumentDto,
  buildTodo,
  documentStatus,
  type MyBusinessDto,
  todayIn,
  zonedToUtc,
} from '@lemonfizz/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDocuments, businesses, notifications } from '../src/db/schema';
import { remindDocuments } from '../src/people/documents';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

const TZ = 'Australia/Adelaide';
const today = todayIn(TZ);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
let env: TestEnv;
let claire: AuthResponse;
let jane: AuthResponse;
let maya: AuthResponse;
let lucy: AuthResponse;
let wattle: string;
let insurance: BusinessDocumentDto;
const as = (who: AuthResponse) => ({ token: who.accessToken });
const deps = () => ({ db: env.ctx.db, notifyQueue: env.ctx.notifyQueue });
const tenAm = (date = today) => zonedToUtc(date, '10:00', TZ);

async function upload(who: AuthResponse, name: string) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(PDF)], { type: 'application/pdf' }), name);
  const res = await fetch(`${env.baseUrl}/files`, {
    method: 'POST',
    headers: { authorization: `Bearer ${who.accessToken}` },
    body: form,
  });
  return (await res.json()) as AttachmentDto;
}
const noticesFor = async (who: AuthResponse, type: string) =>
  (await env.ctx.db.select().from(notifications).where(eq(notifications.userId, who.user.id))).filter(
    (n) => n.type === type,
  );

beforeAll(async () => {
  env = await startTestEnv();
  [claire, jane, maya, lucy] = await Promise.all([
    signIn(env, 'claire@example.com'),
    signIn(env, 'jane@example.com'),
    signIn(env, 'maya@example.com'),
    signIn(env, 'lucy@example.com'),
  ]);
  const [found] = await env.ctx.db.select().from(businesses).where(eq(businesses.name, 'Wattle & Clay'));
  wattle = found?.id ?? '';
});
afterAll(async () => {
  await env.close();
});

describe('business documents', () => {
  it('works out whether a document is current, running out or run out', () => {
    expect(documentStatus(null, today)).toBe('no_expiry');
    expect(documentStatus(addDays(today, 60), today)).toBe('current');
    expect(documentStatus(addDays(today, 30), today)).toBe('expiring');
    expect(documentStatus(addDays(today, -1), today)).toBe('expired');
  });

  it('lets the business add its insurance, and tells the admins', async () => {
    const body = { kind: 'insurance', expiresOn: addDays(today, 200), attachmentIds: [] as string[] };
    expect((await api(env, 'POST', `/businesses/${wattle}/documents`, { ...as(maya), body })).status).toBe(
      400,
    );
    const file = await upload(maya, 'Certificate of currency.pdf');
    // Not for another business's people.
    expect(
      (
        await api(env, 'POST', `/businesses/${wattle}/documents`, {
          ...as(lucy),
          body: { ...body, attachmentIds: [file.id] },
        })
      ).status,
    ).toBe(403);
    const made = await api<BusinessDocumentDto>(env, 'POST', `/businesses/${wattle}/documents`, {
      ...as(maya),
      body: { ...body, attachmentIds: [file.id] },
    });
    expect(made.status).toBe(201);
    insurance = made.body;
    expect(insurance).toMatchObject({
      kind: 'insurance',
      status: 'current',
      uploadedBy: { name: 'Maya Thompson' },
    });
    expect(insurance.files.map((f) => f.fileName)).toEqual(['Certificate of currency.pdf']);
    await waitFor(async () =>
      (await noticesFor(claire, 'document.added')).some(
        (n) => n.title === 'Wattle & Clay added their public liability insurance',
      ),
    );
  });

  it('is confidential: the business and admins who see its records', async () => {
    expect((await api(env, 'GET', `/businesses/${wattle}/documents`, as(lucy))).status).toBe(403);
    expect((await api(env, 'GET', `/businesses/${wattle}/documents`, as(jane))).status).toBe(403);
    const seen = await api<BusinessDocumentDto[]>(env, 'GET', `/businesses/${wattle}/documents`, as(claire));
    expect(seen.body.map((d) => d.id)).toEqual([insurance.id]);
    const [mine] = (await api<MyBusinessDto[]>(env, 'GET', '/me/businesses', as(maya))).body.filter(
      (b) => b.id === wattle,
    );
    expect(mine?.documents.map((d) => d.id)).toEqual([insurance.id]);
  });

  it('reminds the business a month before it runs out, once, and puts it on their list', async () => {
    await env.ctx.db
      .update(businessDocuments)
      .set({ expiresOn: addDays(today, 10) })
      .where(eq(businessDocuments.id, insurance.id));
    // Not before 9am.
    expect(await remindDocuments(deps(), zonedToUtc(today, '08:00', TZ))).toBe(0);
    expect(await remindDocuments(deps(), tenAm())).toBe(1);
    expect(await remindDocuments(deps(), tenAm())).toBe(0);
    await waitFor(async () => (await noticesFor(maya, 'document.expiring')).length === 1);
    const [mine] = (await api<MyBusinessDto[]>(env, 'GET', '/me/businesses', as(maya))).body.filter(
      (b) => b.id === wattle,
    );
    const todo = buildTodo({ documents: mine?.documents });
    expect(todo).toEqual([
      expect.objectContaining({ kind: 'document', title: 'Upload your new public liability insurance' }),
    ]);
  });

  it('tells the business and the admins once it has run out', async () => {
    await env.ctx.db
      .update(businessDocuments)
      .set({ expiresOn: addDays(today, -1) })
      .where(eq(businessDocuments.id, insurance.id));
    expect(await remindDocuments(deps(), tenAm())).toBe(1);
    expect(await remindDocuments(deps(), tenAm())).toBe(0);
    await waitFor(async () => (await noticesFor(maya, 'document.expired')).length === 1);
    await waitFor(async () =>
      (await noticesFor(claire, 'document.expired')).some(
        (n) =>
          n.title === 'Wattle & Clay: public liability insurance has run out' && n.data.forAdmins === true,
      ),
    );
  });

  it('starts again when renewed with a new date and file', async () => {
    const file = await upload(maya, 'Certificate 2027.pdf');
    const renewed = await api<BusinessDocumentDto>(env, 'PUT', `/business-documents/${insurance.id}`, {
      ...as(maya),
      body: { kind: 'insurance', expiresOn: addDays(today, 365), attachmentIds: [file.id] },
    });
    expect(renewed.status).toBe(200);
    expect(renewed.body.status).toBe('current');
    expect(renewed.body.files.map((f) => f.fileName)).toEqual(['Certificate 2027.pdf']);
    const [row] = await env.ctx.db
      .select()
      .from(businessDocuments)
      .where(eq(businessDocuments.id, insurance.id));
    expect(row).toMatchObject({ remindedAt: null, expiredNoticeAt: null });
    await waitFor(async () =>
      (await noticesFor(claire, 'document.added')).some((n) =>
        n.title.startsWith('Wattle & Clay updated their public liability insurance, now to'),
      ),
    );
  });

  it('lets admins who manage the business add and remove documents, audited', async () => {
    const file = await upload(claire, 'Food licence.pdf');
    expect(
      (
        await api(env, 'POST', `/businesses/${wattle}/documents`, {
          ...as(jane),
          body: { kind: 'licence', attachmentIds: [file.id] },
        })
      ).status,
    ).toBe(403);
    const made = await api<BusinessDocumentDto>(env, 'POST', `/businesses/${wattle}/documents`, {
      ...as(claire),
      body: { kind: 'licence', title: 'Food business licence', attachmentIds: [file.id] },
    });
    expect(made.body).toMatchObject({ title: 'Food business licence', status: 'no_expiry' });
    const events = (await api<AuditPageDto>(env, 'GET', '/admin/audit?action=document.changed', as(claire)))
      .body.events;
    expect(events[0]?.summary).toBe("Added Wattle & Clay's food business licence");
    expect((await api(env, 'DELETE', `/business-documents/${made.body.id}`, as(claire))).status).toBe(204);
    const left = await env.ctx.db
      .select()
      .from(businessDocuments)
      .where(and(eq(businessDocuments.businessId, wattle), eq(businessDocuments.kind, 'licence')));
    expect(left).toEqual([]);
  });
});
