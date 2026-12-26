import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { connect, type Db } from './db.ts';

const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

export const runMigrations = (db: Db) => migrate(db, { migrationsFolder });

if (import.meta.main) {
  const db = connect();
  try {
    await runMigrations(db);
    console.log('Database is up to date');
  } finally {
    await db.$client.end();
  }
}
