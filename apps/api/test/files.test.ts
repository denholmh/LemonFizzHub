import type {
  AttachmentDto,
  AuthResponse,
  ConversationDto,
  MessageDto,
  MessagePage,
} from '@lemonfizz/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attachments } from '../src/db/schema';
import { removeStaleUploads } from '../src/files/routes';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

let env: TestEnv;
let maya: AuthResponse; // vendor at Mount Barker + Blackwood
let ravi: AuthResponse; // vendor at Christies Beach only
let priya: AuthResponse; // vendor at all three
let claire: AuthResponse; // owner
let blackwood: ConversationDto;

// A 1x1 PNG.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');

beforeAll(async () => {
  process.env.UPLOAD_MAX_MB = '1';
  env = await startTestEnv();
  delete process.env.UPLOAD_MAX_MB;
  maya = await signIn(env, 'maya@example.com');
  ravi = await signIn(env, 'ravi@example.com');
  priya = await signIn(env, 'priya@example.com');
  claire = await signIn(env, 'claire@example.com');
  const convs = (await api<ConversationDto[]>(env, 'GET', '/conversations', { token: maya.accessToken }))
    .body;
  const found = convs.find((c) => c.kind === 'location' && c.title === 'Blackwood');
  if (!found) throw new Error('no Blackwood chat');
  blackwood = found;
});
afterAll(async () => {
  await env.close();
});

async function upload(
  auth: AuthResponse | null,
  bytes: Buffer,
  name: string,
  options: { type?: string; fields?: Record<string, string> } = {},
) {
  const form = new FormData();
  for (const [k, v] of Object.entries(options.fields ?? {})) form.append(k, v);
  form.append(
    'file',
    new Blob([new Uint8Array(bytes)], { type: options.type ?? 'application/octet-stream' }),
    name,
  );
  const res = await fetch(`${env.baseUrl}/files`, {
    method: 'POST',
    headers: auth ? { authorization: `Bearer ${auth.accessToken}` } : {},
    body: form,
  });
  const text = await res.text();
  return {
    status: res.status,
    body: (text ? JSON.parse(text) : undefined) as AttachmentDto & { error?: string },
  };
}

const send = (auth: AuthResponse, body: Record<string, unknown>) =>
  api<MessageDto & { message?: string }>(env, 'POST', `/conversations/${blackwood.id}/messages`, {
    token: auth.accessToken,
    body,
  });

describe('uploading', () => {
  it('needs a sign-in', async () => {
    expect((await upload(null, PNG, 'a.png')).status).toBe(401);
  });

  it('works out the type from the file, not its name or what the browser said', async () => {
    const res = await upload(maya, PNG, 'not-really.txt', {
      type: 'text/plain',
      fields: { width: '1', height: '1' },
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      fileName: 'not-really.txt',
      contentType: 'image/png',
      kind: 'image',
      size: PNG.length,
      width: 1,
      height: 1,
    });
    expect(res.body.url).toMatch(new RegExp(`^/files/${res.body.id}\\?exp=\\d+&sig=`));
  });

  it('refuses pages, scripts and pictures that can run code, whatever they are called', async () => {
    const html = await upload(maya, Buffer.from('<html><script>alert(1)</script></html>'), 'menu.jpg', {
      type: 'image/jpeg',
    });
    expect(html.status).toBe(415);
    expect(html.body.error).toBe('unsupported_file');
    const svg = await upload(maya, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'logo.svg');
    expect(svg.status).toBe(415);
    const empty = await upload(maya, Buffer.alloc(0), 'empty.png');
    expect(empty.status).toBe(415);
  });

  it('takes text and CSV files by name when they really are text', async () => {
    const csv = await upload(maya, Buffer.from('date,shop\n2026-12-10,Blackwood\n'), 'stock.csv');
    expect(csv.status).toBe(201);
    expect(csv.body).toMatchObject({ contentType: 'text/csv', kind: 'file' });
    const binary = await upload(maya, Buffer.from([0, 1, 2, 3, 0, 255]), 'notes.txt');
    expect(binary.status).toBe(415);
  });

  it('refuses files over the limit and keeps nothing of them', async () => {
    const before = await env.ctx.db.select().from(attachments);
    const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]);
    const res = await upload(maya, big, 'huge.png');
    expect(res.status).toBe(413);
    expect(res.body.error).toBe('too_large');
    expect(await env.ctx.db.select().from(attachments)).toHaveLength(before.length);
  });
});

describe('sending files in chat', () => {
  it('sends a photo with no words, and members see it', async () => {
    const photo = await upload(maya, PNG, 'IMG_0042', { fields: { width: '1', height: '1' } });
    expect(photo.body.fileName).toBe('IMG_0042.png');
    const sent = await send(maya, { body: '', clientId: 'att-1', attachmentIds: [photo.body.id] });
    expect(sent.status).toBe(201);
    expect(sent.body.body).toBe('');
    expect(sent.body.attachments.map((a) => a.id)).toEqual([photo.body.id]);

    const page = await api<MessagePage>(env, 'GET', `/conversations/${blackwood.id}/messages`, {
      token: priya.accessToken,
    });
    const seen = page.body.messages.find((m) => m.id === sent.body.id);
    expect(seen?.attachments[0]).toMatchObject({
      id: photo.body.id,
      kind: 'image',
      contentType: 'image/png',
    });

    const convs = (await api<ConversationDto[]>(env, 'GET', '/conversations', { token: priya.accessToken }))
      .body;
    expect(convs.find((c) => c.id === blackwood.id)?.lastMessage?.attachments).toHaveLength(1);
  });

  it('keeps the order files were added in', async () => {
    const a = await upload(maya, PDF, 'roster.pdf');
    const b = await upload(maya, PNG, 'b.png');
    const sent = await send(maya, {
      body: 'Both here',
      clientId: 'att-2',
      attachmentIds: [b.body.id, a.body.id],
    });
    expect(sent.body.attachments.map((x) => x.fileName)).toEqual(['b.png', 'roster.pdf']);
    expect(sent.body.attachments[1]?.kind).toBe('pdf');
  });

  it("won't send someone else's upload, or one already sent, and sends nothing then", async () => {
    const mine = await upload(maya, PNG, 'mine.png');
    const theirs = await send(priya, { body: 'look', clientId: 'att-3', attachmentIds: [mine.body.id] });
    expect(theirs.status).toBe(400);
    const page = await api<MessagePage>(env, 'GET', `/conversations/${blackwood.id}/messages`, {
      token: priya.accessToken,
    });
    expect(page.body.messages.some((m) => m.clientId === 'att-3')).toBe(false);

    const ok = await send(maya, { body: 'one', clientId: 'att-4', attachmentIds: [mine.body.id] });
    expect(ok.status).toBe(201);
    const again = await send(maya, { body: 'two', clientId: 'att-5', attachmentIds: [mine.body.id] });
    expect(again.status).toBe(400);
    // A retry of the first message still returns it, files and all.
    const retry = await send(maya, { body: 'one', clientId: 'att-4', attachmentIds: [mine.body.id] });
    expect(retry.status).toBe(201);
    expect(retry.body.id).toBe(ok.body.id);
    expect(retry.body.attachments).toHaveLength(1);
  });

  it('needs words or a file', async () => {
    const res = await send(maya, { body: '   ', clientId: 'att-6' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Message is empty');
  });

  it('lets the uploader take back a file before sending, and no one else', async () => {
    const up = await upload(maya, PNG, 'oops.png');
    expect((await api(env, 'DELETE', `/files/${up.body.id}`, { token: priya.accessToken })).status).toBe(404);
    expect((await api(env, 'DELETE', `/files/${up.body.id}`, { token: maya.accessToken })).status).toBe(204);
    const res = await send(maya, { body: 'x', clientId: 'att-7', attachmentIds: [up.body.id] });
    expect(res.status).toBe(400);
  });

  it('says what was sent in the push when there are no words', async () => {
    await api(env, 'POST', '/devices', {
      token: claire.accessToken,
      body: { platform: 'ios', pushToken: 'ExponentPushToken[files-claire]', appVersion: '1.0.0' },
    });
    env.push.sent.length = 0;
    const photo = await upload(maya, PNG, 'p.png');
    await send(maya, { body: '', clientId: 'att-8', attachmentIds: [photo.body.id] });
    const push = await waitFor(() =>
      env.push.sent.find((p) => p.token === 'ExponentPushToken[files-claire]'),
    );
    expect(push.body).toBe('Maya Thompson: 📎 Photo');
  });
});

describe('fetching files', () => {
  let photo: AttachmentDto;
  let pdf: AttachmentDto;

  beforeAll(async () => {
    photo = (await upload(maya, PNG, 'shop front.png')).body;
    pdf = (await upload(maya, PDF, 'Roster – week 2.pdf')).body;
    const sent = await send(maya, {
      body: 'files',
      clientId: 'att-fetch',
      attachmentIds: [photo.id, pdf.id],
    });
    [photo, pdf] = sent.body.attachments as [AttachmentDto, AttachmentDto];
  });

  it('serves a signed link without a sign-in, safely', async () => {
    const res = await fetch(`${env.baseUrl}${photo.url}`);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(res.headers.get('content-disposition')).toMatch(/^inline; filename="shop front.png"/);
    expect(res.headers.get('cache-control')).toMatch(/^private, max-age=\d+$/);
  });

  it('downloads documents rather than opening them in the page, keeping the real name', async () => {
    const res = await fetch(`${env.baseUrl}${pdf.url}`);
    expect(res.status).toBe(200);
    const disposition = res.headers.get('content-disposition') ?? '';
    expect(disposition).toMatch(/^attachment; filename="Roster _ week 2.pdf"/);
    expect(disposition).toContain(`filename*=UTF-8''${encodeURIComponent('Roster – week 2.pdf')}`);
  });

  it('refuses links that were changed or have run out', async () => {
    const forged = photo.url.replace(/sig=[^&]+/, 'sig=AAAA');
    expect((await fetch(`${env.baseUrl}${forged}`)).status).toBe(403);
    const otherFile = pdf.url.replace(pdf.id, photo.id);
    expect((await fetch(`${env.baseUrl}${otherFile}`)).status).toBe(403);
    const old = env.ctx.fileLinks.url(photo.id, Date.now() - 13 * 60 * 60 * 1000);
    expect((await fetch(`${env.baseUrl}${old}`)).status).toBe(403);
  });

  it('only gives links to people in the chat', async () => {
    const page = await api<MessagePage>(env, 'GET', `/conversations/${blackwood.id}/messages`, {
      token: ravi.accessToken,
    });
    expect(page.status).toBe(404);
  });

  it('serves parts of a file, as video players ask for', async () => {
    const part = await fetch(`${env.baseUrl}${photo.url}`, { headers: { range: 'bytes=1-3' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 1-3/${PNG.length}`);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(PNG.subarray(1, 4));
    const tail = await fetch(`${env.baseUrl}${photo.url}`, { headers: { range: 'bytes=-4' } });
    expect(Buffer.from(await tail.arrayBuffer())).toEqual(PNG.subarray(PNG.length - 4));
    const beyond = await fetch(`${env.baseUrl}${photo.url}`, { headers: { range: `bytes=${PNG.length}-` } });
    expect(beyond.status).toBe(416);
  });
});

describe('tidying up', () => {
  it('removes uploads nobody sent after a day, file and all', async () => {
    const up = await upload(maya, PNG, 'forgotten.png');
    const [row] = await env.ctx.db.select().from(attachments).where(eq(attachments.id, up.body.id));
    if (!row) throw new Error('upload missing');
    expect(await env.ctx.files.size(row.storageKey)).toBe(PNG.length);

    expect(await removeStaleUploads(env.ctx)).toBe(0);
    await env.ctx.db
      .update(attachments)
      .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
      .where(eq(attachments.id, up.body.id));
    expect(await removeStaleUploads(env.ctx)).toBe(1);
    expect(await env.ctx.files.size(row.storageKey)).toBeNull();
    // Sent files stay.
    const sent = await env.ctx.db.select().from(attachments);
    expect(sent.every((a) => a.messageId !== null || a.createdAt > new Date(Date.now() - 60_000))).toBe(true);
  });
});

describe('files in announcements and articles', () => {
  it('shows an announcement’s pictures to the people it went to', async () => {
    const photo = (await upload(claire, PNG, 'new-signage.png', { fields: { width: '1', height: '1' } }))
      .body;
    const sent = await api<{ id: string; attachments: AttachmentDto[] }>(env, 'POST', '/announcements', {
      token: claire.accessToken,
      body: {
        title: 'New signage',
        body: 'Here is how the new signs look.',
        audience: [{ kind: 'shop', id: blackwood.shopId }],
        send: 'now',
        attachmentIds: [photo.id],
      },
    });
    expect(sent.status).toBe(201);
    expect(sent.body.attachments.map((a) => a.id)).toEqual([photo.id]);

    const inbox = await api<{ id: string; attachments: AttachmentDto[] }[]>(env, 'GET', '/announcements', {
      token: maya.accessToken,
    });
    const mine = inbox.body.find((a) => a.id === sent.body.id);
    expect(mine?.attachments[0]?.kind).toBe('image');
    const res = await fetch(`${env.baseUrl}${mine?.attachments[0]?.url}`);
    expect(res.status).toBe(200);

    // Already part of an announcement: it can't go into a message as well.
    const reuse = await send(claire, { body: 'again', clientId: 'reuse-1', attachmentIds: [photo.id] });
    expect(reuse.status).toBe(400);
  });

  it('drops files taken off a draft, and refuses other people’s uploads', async () => {
    const keep = (await upload(claire, PNG, 'keep.png')).body;
    const drop = (await upload(claire, PDF, 'drop.pdf')).body;
    const draft = await api<{ id: string; attachments: AttachmentDto[] }>(env, 'POST', '/announcements', {
      token: claire.accessToken,
      body: {
        title: 'Draft with files',
        body: 'Not yet.',
        audience: [{ kind: 'everyone', id: null }],
        send: 'draft',
        attachmentIds: [drop.id, keep.id],
      },
    });
    expect(draft.body.attachments.map((a) => a.fileName)).toEqual(['drop.pdf', 'keep.png']);
    const [dropRow] = await env.ctx.db.select().from(attachments).where(eq(attachments.id, drop.id));

    const mayas = (await upload(maya, PNG, 'mayas.png')).body;
    const stolen = await api(env, 'PUT', `/announcements/${draft.body.id}`, {
      token: claire.accessToken,
      body: {
        title: 'Draft with files',
        body: 'Not yet.',
        audience: [{ kind: 'everyone', id: null }],
        send: 'draft',
        attachmentIds: [keep.id, mayas.id],
      },
    });
    expect(stolen.status).toBe(400);

    const edited = await api<{ attachments: AttachmentDto[] }>(
      env,
      'PUT',
      `/announcements/${draft.body.id}`,
      {
        token: claire.accessToken,
        body: {
          title: 'Draft with files',
          body: 'Not yet.',
          audience: [{ kind: 'everyone', id: null }],
          send: 'draft',
          attachmentIds: [keep.id],
        },
      },
    );
    expect(edited.body.attachments.map((a) => a.fileName)).toEqual(['keep.png']);
    expect(await env.ctx.files.size(dropRow?.storageKey ?? '')).toBeNull();

    // Owned files are never tidied away as unsent uploads.
    await env.ctx.db
      .update(attachments)
      .set({ createdAt: new Date(Date.now() - 3 * 86_400_000) })
      .where(eq(attachments.id, keep.id));
    await removeStaleUploads(env.ctx);
    expect((await env.ctx.db.select().from(attachments).where(eq(attachments.id, keep.id))).length).toBe(1);
  });

  it('keeps an article’s documents with it, and removes them with it', async () => {
    const guide = (await upload(claire, PDF, 'Till guide.pdf')).body;
    const article = await api<{ id: string; attachments: AttachmentDto[] }>(
      env,
      'POST',
      '/knowledge/articles',
      {
        token: claire.accessToken,
        body: { title: 'Using the till', body: 'See the guide below.', attachmentIds: [guide.id] },
      },
    );
    expect(article.status).toBe(201);
    expect(article.body.attachments[0]).toMatchObject({ fileName: 'Till guide.pdf', kind: 'pdf' });
    const read = await api<{ attachments: AttachmentDto[] }>(
      env,
      'GET',
      `/knowledge/articles/${article.body.id}`,
      {
        token: maya.accessToken,
      },
    );
    expect(read.body.attachments).toHaveLength(1);

    const [row] = await env.ctx.db.select().from(attachments).where(eq(attachments.id, guide.id));
    await api(env, 'DELETE', `/knowledge/articles/${article.body.id}`, { token: claire.accessToken });
    expect(await env.ctx.files.size(row?.storageKey ?? '')).toBeNull();
  });
});
