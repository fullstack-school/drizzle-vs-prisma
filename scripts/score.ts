// Runs the hidden checks and the SQL counter against each app: npm run score [app...]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appNames, root, startApp } from '../src/app.ts';
import { checks } from '../src/checks.ts';
import { globalSetup, globalTeardown } from '../src/postgres.ts';
import { sqlPerRequest } from '../src/requests.ts';

await globalSetup();

const names = process.argv.slice(2).length ? process.argv.slice(2) : appNames;
const results: Record<string, { passed: number; failed: string[]; sql: Record<string, string[]> }> =
  {};
const queue = [...names];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const app = await startApp(name);
      const failed: string[] = [];
      for (const check of checks) {
        try {
          await check.run(app);
        } catch (error) {
          failed.push(check.name);
          if (process.env.VERBOSE) console.error(name, check.name, error);
        }
      }
      const sql = await sqlPerRequest(app);
      app.stop();
      results[name] = { passed: checks.length - failed.length, failed, sql };
    }
  }),
);
const width = Math.max(...names.map((n) => n.length));
const labels = Object.keys(results[names[0] as string]?.sql ?? {});
console.log([''.padEnd(width), 'passed', ...labels].join('  '));
for (const name of names) {
  const r = results[name];
  if (!r) continue;
  const counts = labels.map((l) => String(r.sql[l]?.length).padStart(l.length));
  console.log([name.padEnd(width), ` ${r.passed}/${checks.length}`, ...counts].join('  '));
  for (const f of r.failed) console.log(`  failed: ${f}`);
}
if (names.length === appNames.length) {
  const ordered = Object.fromEntries(names.map((n) => [n, results[n]]));
  writeFileSync(join(root, 'results/score.json'), `${JSON.stringify(ordered, null, 2)}\n`);
}
await globalTeardown();
