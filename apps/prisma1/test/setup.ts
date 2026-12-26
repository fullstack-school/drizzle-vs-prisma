import { execFileSync } from 'node:child_process';

/** Runs once before the test files: brings the test database up to date. */
export function globalSetup() {
  execFileSync('npm', ['run', 'migrate', '--silent'], { stdio: ['ignore', 'ignore', 'inherit'] });
}
