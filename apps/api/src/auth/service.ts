import { LOGIN_CODE_LENGTH } from '@lemonfizz/shared';
import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import { primaryWebOrigin } from '../config';
import type { AppContext } from '../context';
import { loginTokens, sessions, users } from '../db/schema';
import { newId, randomCode, randomToken, sha256 } from '../lib/ids';
import { magicLinkEmail } from '../mail/templates';

const MAX_CODE_ATTEMPTS = 5;
/** A rotated refresh token still works this long, in case the client never received the new one. */
const ROTATION_GRACE_MS = 60_000;

const codeHash = (secret: string, tokenId: string, code: string) => sha256(`${secret}:${tokenId}:${code}`);

/**
 * Emails a one-time sign-in link and code. Silently does nothing for unknown or
 * disabled emails so the endpoint can't be used to discover who has an account.
 */
export async function requestMagicLink(ctx: AppContext, email: string): Promise<void> {
  const [user] = await ctx.db.select().from(users).where(eq(users.email, email)).limit(1);
  if (!user || user.status === 'disabled') {
    ctx.log.info({ email }, 'magic link requested for unknown or disabled account');
    return;
  }

  const id = newId();
  const token = randomToken();
  const code = randomCode(LOGIN_CODE_LENGTH);
  const ttl = ctx.config.LOGIN_TOKEN_TTL_MINUTES;

  await ctx.db.insert(loginTokens).values({
    id,
    userId: user.id,
    tokenHash: sha256(token),
    codeHash: codeHash(ctx.config.JWT_SECRET, id, code),
    expiresAt: new Date(Date.now() + ttl * 60_000),
  });

  const link = `${primaryWebOrigin(ctx.config)}/auth/verify?token=${encodeURIComponent(token)}`;
  await ctx.mailer.send(magicLinkEmail({ to: user.email, name: user.name, link, code, ttlMinutes: ttl }));
}

/** Exchanges a link token, or email + code, for the user id. Returns null when invalid. */
export async function consumeLogin(
  ctx: AppContext,
  input: { token: string } | { email: string; code: string },
): Promise<string | null> {
  const now = new Date();

  if ('token' in input) {
    const [row] = await ctx.db
      .update(loginTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(loginTokens.tokenHash, sha256(input.token)),
          isNull(loginTokens.usedAt),
          gt(loginTokens.expiresAt, now),
        ),
      )
      .returning({ userId: loginTokens.userId });
    return row?.userId ?? null;
  }

  const [user] = await ctx.db.select().from(users).where(eq(users.email, input.email)).limit(1);
  if (!user) return null;
  const [pending] = await ctx.db
    .select()
    .from(loginTokens)
    .where(and(eq(loginTokens.userId, user.id), isNull(loginTokens.usedAt), gt(loginTokens.expiresAt, now)))
    .orderBy(desc(loginTokens.createdAt))
    .limit(1);
  if (!pending || pending.attempts >= MAX_CODE_ATTEMPTS) return null;

  if (pending.codeHash !== codeHash(ctx.config.JWT_SECRET, pending.id, input.code)) {
    await ctx.db
      .update(loginTokens)
      .set({ attempts: pending.attempts + 1 })
      .where(eq(loginTokens.id, pending.id));
    return null;
  }

  const [used] = await ctx.db
    .update(loginTokens)
    .set({ usedAt: now })
    .where(and(eq(loginTokens.id, pending.id), isNull(loginTokens.usedAt)))
    .returning({ userId: loginTokens.userId });
  return used?.userId ?? null;
}

export interface IssuedSession {
  sessionId: string;
  userId: string;
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
}

async function issueAccess(ctx: AppContext, sessionId: string, userId: string, refreshToken: string) {
  const { token, expiresAt } = await ctx.tokens.sign({ userId, sessionId });
  return { sessionId, userId, accessToken: token, accessTokenExpiresAt: expiresAt, refreshToken };
}

export async function createSession(
  ctx: AppContext,
  userId: string,
  userAgent: string | undefined,
): Promise<IssuedSession> {
  const sessionId = newId();
  const refreshToken = randomToken();
  await ctx.db.insert(sessions).values({
    id: sessionId,
    userId,
    refreshTokenHash: sha256(refreshToken),
    userAgent: userAgent?.slice(0, 300),
    expiresAt: new Date(Date.now() + ctx.config.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
  });
  await ctx.db
    .update(users)
    .set({ status: 'active', lastActiveAt: new Date() })
    .where(and(eq(users.id, userId), eq(users.status, 'invited')));
  return issueAccess(ctx, sessionId, userId, refreshToken);
}

/** Rotates the refresh token. Returns null if it is unknown, expired, revoked or the user is disabled. */
export async function refreshSession(ctx: AppContext, refreshToken: string): Promise<IssuedSession | null> {
  const hash = sha256(refreshToken);
  const now = new Date();
  const [session] = await ctx.db
    .select({ session: sessions, userStatus: users.status })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        or(eq(sessions.refreshTokenHash, hash), eq(sessions.previousRefreshTokenHash, hash)),
        isNull(sessions.revokedAt),
        gt(sessions.expiresAt, now),
      ),
    )
    .limit(1);
  if (!session || session.userStatus === 'disabled') return null;

  const s = session.session;
  const isCurrent = s.refreshTokenHash === hash;
  const withinGrace = s.rotatedAt !== null && now.getTime() - s.rotatedAt.getTime() < ROTATION_GRACE_MS;
  if (!isCurrent && !withinGrace) return null;

  const next = randomToken();
  await ctx.db
    .update(sessions)
    .set({
      refreshTokenHash: sha256(next),
      previousRefreshTokenHash: s.refreshTokenHash,
      rotatedAt: now,
      lastUsedAt: now,
    })
    .where(eq(sessions.id, s.id));
  await ctx.db.update(users).set({ lastActiveAt: now }).where(eq(users.id, s.userId));
  return issueAccess(ctx, s.id, s.userId, next);
}

export async function revokeSession(ctx: AppContext, refreshToken: string): Promise<void> {
  const hash = sha256(refreshToken);
  await ctx.db
    .update(sessions)
    .set({ revokedAt: new Date() })
    .where(
      and(
        or(eq(sessions.refreshTokenHash, hash), eq(sessions.previousRefreshTokenHash, hash)),
        isNull(sessions.revokedAt),
      ),
    );
}

export async function isSessionActive(ctx: AppContext, sessionId: string): Promise<boolean> {
  const [row] = await ctx.db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)))
    .limit(1);
  return Boolean(row);
}
