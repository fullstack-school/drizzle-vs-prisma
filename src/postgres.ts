// Starts a throwaway Postgres for the tests and scripts, unless DATABASE_URL already names one.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type EmbeddedPostgres from 'embedded-postgres';

let server: EmbeddedPostgres | undefined;
let databaseDir = '';

export async function globalSetup() {
  if (process.env.DATABASE_URL) return;
  const { default: Embedded } = await import('embedded-postgres');
  databaseDir = mkdtempSync(join(tmpdir(), 'pg-'));
  const port = 5544;
  server = new Embedded({
    databaseDir,
    port,
    user: 'postgres',
    password: 'postgres',
    persistent: false,
    postgresFlags: ['-c', 'max_connections=300'],
    onLog: () => {},
  });
  await server.initialise();
  await server.start();
  process.env.DATABASE_URL = `postgres://postgres:postgres@localhost:${port}/postgres`;
}

export async function globalTeardown() {
  await server?.stop();
  if (databaseDir) rmSync(databaseDir, { recursive: true, force: true });
}
