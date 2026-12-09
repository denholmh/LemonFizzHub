import type { AuthResponse, MeDto } from '@lemonfizz/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { users } from '../src/db/schema';
import { api, lastCode, lastLinkToken, signIn, startTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await startTestEnv();
});
afterAll(async () => {
  await env.close();
});

describe('magic link sign-in', () => {
  it('signs in with the emailed link token', async () => {
    const res = await api(env, 'POST', '/auth/magic-link', { body: { email: 'Maya@Example.com ' } });
    expect(res.status).toBe(202);
    const token = lastLinkToken(env, 'maya@example.com');

    const verified = await api<AuthResponse>(env, 'POST', '/auth/verify', { body: { token } });
    expect(verified.status).toBe(200);
    expect(verified.body.user.email).toBe('maya@example.com');
    expect(verified.body.user.businesses.map((b) => b.name)).toEqual(['Wattle & Clay']);
    expect(verified.body.user.isAdmin).toBe(false);

    // single use
    const again = await api(env, 'POST', '/auth/verify', { body: { token } });
    expect(again.status).toBe(401);
  });

  it('signs in with the 6-digit code', async () => {
    const auth = await signIn(env, 'jo@example.com');
    const me = await api<MeDto>(env, 'GET', '/me', { token: auth.accessToken });
    expect(me.status).toBe(200);
    expect(me.body.name).toBe('Jo Parker');
  });

  it('locks the code after too many wrong guesses', async () => {
    await api(env, 'POST', '/auth/magic-link', { body: { email: 'tom@example.com' } });
    const code = lastCode(env, 'tom@example.com');
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const res = await api(env, 'POST', '/auth/verify', { body: { email: 'tom@example.com', code: wrong } });
      expect(res.status).toBe(401);
    }
    const right = await api(env, 'POST', '/auth/verify', { body: { email: 'tom@example.com', code } });
    expect(right.status).toBe(401);
  });

  it('does not reveal whether an email has an account', async () => {
    const before = env.mailer.sent.length;
    const res = await api(env, 'POST', '/auth/magic-link', { body: { email: 'nobody@example.com' } });
    expect(res.status).toBe(202);
    expect(env.mailer.sent.length).toBe(before);
  });

  it('rate limits sign-in emails per address, not per network (shop wifi is shared)', async () => {
    for (let i = 0; i < 5; i++) {
      expect(
        (await api(env, 'POST', '/auth/magic-link', { body: { email: 'hannah@example.com' } })).status,
      ).toBe(202);
    }
    expect(
      (await api(env, 'POST', '/auth/magic-link', { body: { email: 'hannah@example.com' } })).status,
    ).toBe(429);
    expect((await api(env, 'POST', '/auth/magic-link', { body: { email: 'nate@example.com' } })).status).toBe(
      202,
    );
  });

  it('rejects requests without a valid access token', async () => {
    expect((await api(env, 'GET', '/me')).status).toBe(401);
    expect((await api(env, 'GET', '/me', { token: 'not-a-token' })).status).toBe(401);
  });
});

describe('sessions', () => {
  it('rotates refresh tokens, tolerates a lost response briefly, and logs out', async () => {
    const auth = await signIn(env, 'sam@example.com');

    const first = await api<AuthResponse>(env, 'POST', '/auth/refresh', {
      body: { refreshToken: auth.refreshToken },
    });
    expect(first.status).toBe(200);
    expect(first.body.refreshToken).not.toBe(auth.refreshToken);

    // The client never saw `first` (network dropped) and retries with the old token: still OK within grace.
    const retry = await api<AuthResponse>(env, 'POST', '/auth/refresh', {
      body: { refreshToken: auth.refreshToken },
    });
    expect(retry.status).toBe(200);

    const out = await api(env, 'POST', '/auth/logout', { body: { refreshToken: retry.body.refreshToken } });
    expect(out.status).toBe(204);
    const after = await api(env, 'POST', '/auth/refresh', {
      body: { refreshToken: retry.body.refreshToken },
    });
    expect(after.status).toBe(401);
  });

  it('blocks disabled users from signing in or refreshing', async () => {
    const auth = await signIn(env, 'dan@example.com');
    await env.ctx.db.update(users).set({ status: 'disabled' }).where(eq(users.email, 'dan@example.com'));

    expect((await api(env, 'GET', '/me', { token: auth.accessToken })).status).toBe(401);
    expect(
      (await api(env, 'POST', '/auth/refresh', { body: { refreshToken: auth.refreshToken } })).status,
    ).toBe(401);

    const before = env.mailer.sent.length;
    await api(env, 'POST', '/auth/magic-link', { body: { email: 'dan@example.com' } });
    expect(env.mailer.sent.length).toBe(before);
  });
});
