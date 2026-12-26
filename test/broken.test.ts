// The checks have to be able to fail: take the row lock out of one app and the oversell check must catch it.
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { freshDatabase, migrate, root, startApp } from '../src/app.ts';
import { checks } from '../src/checks.ts';

test('drizzle1 without its row lock fails the oversell check', async () => {
  const from = join(root, 'apps/drizzle1');
  const dir = mkdtempSync(join(tmpdir(), 'broken-'));
  cpSync(from, dir, { recursive: true, filter: (p) => !/\/(node_modules|\.bundle)$/.test(p) });
  symlinkSync(join(from, 'node_modules'), join(dir, 'node_modules'));
  const file = join(dir, 'src/orders.ts');
  const source = readFileSync(file, 'utf8');
  const unlocked = source.replace(/\s*\.for\(['"][a-z ]*update['"]\)/g, '');
  assert.notEqual(unlocked, source);
  writeFileSync(file, unlocked);
  const databaseUrl = await freshDatabase('check_broken');
  migrate(dir, databaseUrl);
  const app = await startApp(dir, databaseUrl);
  try {
    const oversell = checks.find((c) => c.name.startsWith('20 simultaneous orders'));
    await assert.rejects(async () => oversell?.run(app));
  } finally {
    app.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
