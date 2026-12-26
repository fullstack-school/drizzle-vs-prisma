import { drizzle, type NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { PgDatabase } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema.ts';

export function connect(connectionString: string) {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 10_000 });
  // Without a listener, losing an idle connection would crash the process.
  pool.on('error', (err) => console.error('Idle database connection failed:', err));
  return { pool, db: drizzle(pool, { schema }) };
}

/** Either the database itself or an open transaction. */
export type Db = PgDatabase<NodePgQueryResultHKT, typeof schema>;

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}
