import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1')
  .optional();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().default(4000),

  DATABASE_URL: z.string().default('postgres://lemonfizz:lemonfizz@localhost:5432/lemonfizz'),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  /** Public origin of the API, e.g. https://api.hub.example.com */
  API_ORIGIN: z.url().default('http://localhost:4000'),
  /** Public origin of the web app; magic links point here. Comma-separate extra CORS origins. */
  WEB_ORIGIN: z.string().default('http://localhost:5173'),

  /** HMAC secret for access tokens. At least 32 random characters in production. */
  JWT_SECRET: z.string().min(32).default('dev-only-secret-change-me-dev-only-secret'),
  ACCESS_TOKEN_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(60),
  LOGIN_TOKEN_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  /** Behind FlyWP's nginx-proxy, trust X-Forwarded-* headers. */
  TRUST_PROXY: bool.default(true),

  /** smtp: send real email via SMTP_URL. log: print emails to the log (development). */
  MAIL_TRANSPORT: z.enum(['smtp', 'log']).default('log'),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('Lemon Fizz Hub <hub@example.com>'),

  /** expo: deliver through Expo's push service (APNs + FCM). log: print instead of sending. */
  PUSH_PROVIDER: z.enum(['expo', 'log']).default('log'),
  /** Optional: enables Expo "enhanced push security". */
  EXPO_ACCESS_TOKEN: z.string().optional(),

  /**
   * Turns on the AI assistant (rules in plain English, draft explanations). Without it the app
   * works fully; those shortcuts are hidden.
   */
  ANTHROPIC_API_KEY: z.string().optional(),
  /** The release running, set when the image is built; shown on System status. */
  APP_VERSION: z.string().default('dev'),
  AI_MODEL: z.string().default('claude-opus-5-5'),

  /** Where shared files are kept: a Docker volume in production. */
  FILES_DIR: z.string().default('./data/files'),
  /** Largest file someone can share, in megabytes. */
  UPLOAD_MAX_MB: z.coerce.number().int().min(1).max(200).default(25),

  /** The roster engine (services/roster-engine) on the private network. */
  ENGINE_URL: z.url().default('http://localhost:8000'),

  /** Bootstrap the first owner account on migrate (idempotent). */
  OWNER_EMAIL: z.string().optional(),
  OWNER_NAME: z.string().default('Owner'),
});

export type Config = z.infer<typeof envSchema> & {
  webOrigins: string[];
  isProd: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const cfg = parsed.data;
  const isProd = cfg.NODE_ENV === 'production';
  if (isProd && cfg.JWT_SECRET.startsWith('dev-only')) {
    throw new Error('JWT_SECRET must be set in production');
  }
  if (isProd && cfg.MAIL_TRANSPORT !== 'smtp') {
    // The log transport writes sign-in codes to the logs; never allow it in production.
    throw new Error('MAIL_TRANSPORT must be smtp in production');
  }
  if (cfg.MAIL_TRANSPORT === 'smtp' && !cfg.SMTP_URL) {
    throw new Error('SMTP_URL is required when MAIL_TRANSPORT=smtp');
  }
  const webOrigins = cfg.WEB_ORIGIN.split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return { ...cfg, webOrigins, isProd };
}

/** The first WEB_ORIGIN is where magic links point. */
export function primaryWebOrigin(cfg: Config): string {
  return cfg.webOrigins[0] ?? 'http://localhost:5173';
}
