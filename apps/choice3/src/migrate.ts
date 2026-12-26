import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { connect, databaseUrl, type Db } from './db.ts';

const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

export function runMigrations(db: Db, migrationsSchema?: string) {
  return migrate(db, { migrationsFolder, migrationsSchema });
}

if (import.meta.main) {
  const db = connect({ connectionString: databaseUrl() });
  try {
    await runMigrations(db);
    console.log('Database is up to date');
  } finally {
    await db.$client.end();
  }
}
