import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb, type Db } from './db.ts';

export const runMigrations = (db: Db) =>
  migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });

if (import.meta.main) {
  const db = createDb(process.env.DATABASE_URL);
  try {
    await runMigrations(db);
    console.log('Database is up to date');
  } finally {
    await db.$client.end();
  }
}
