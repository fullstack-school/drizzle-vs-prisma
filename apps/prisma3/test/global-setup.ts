import { execFileSync } from 'node:child_process';

/** Runs once before the test files, which inherit this environment. */
export function globalSetup() {
  process.env['DATABASE_URL'] ??= 'postgres://postgres:postgres@localhost:5433/prisma3';
  execFileSync('npm', ['run', 'migrate'], { stdio: ['ignore', 'ignore', 'inherit'] });
}
