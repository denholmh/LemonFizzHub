import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { loadConfig } from './config';
import { createDb } from './db/client';
import { users } from './db/schema';
import { newId } from './lib/ids';

/**
 * Applies pending migrations, then makes sure the owner account exists (if OWNER_EMAIL is set).
 * Safe to run on every deploy.
 */
export async function runMigrations(databaseUrl: string, migrationsFolder: string) {
  const { db, sql } = createDb(databaseUrl, { max: 1 });
  try {
    await migrate(db, { migrationsFolder });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export function defaultMigrationsFolder(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/migrate.ts -> src/db/migrations ; dist/migrate.js -> dist/migrations (copied at build)
  return path.basename(here) === 'dist' ? path.join(here, 'migrations') : path.join(here, 'db', 'migrations');
}

async function main() {
  const config = loadConfig();
  await runMigrations(config.DATABASE_URL, defaultMigrationsFolder());
  console.log('migrations applied');

  if (config.OWNER_EMAIL) {
    const email = config.OWNER_EMAIL.trim().toLowerCase();
    const { db, sql } = createDb(config.DATABASE_URL, { max: 1 });
    try {
      const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);
      if (!existing) {
        await db
          .insert(users)
          .values({ id: newId(), email, name: config.OWNER_NAME, isOwner: true, status: 'active' });
        console.log(`owner account created for ${email}`);
      } else if (!existing.isOwner) {
        await db.update(users).set({ isOwner: true }).where(eq(users.id, existing.id));
        console.log(`${email} promoted to owner`);
      }
    } finally {
      await sql.end({ timeout: 5 });
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
