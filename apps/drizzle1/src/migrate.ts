import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { connect, requireEnv } from './db.ts';

const { pool, db } = connect(requireEnv('DATABASE_URL'));
try {
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) });
  console.log('Database is up to date');
} finally {
  await pool.end();
}
