// What each build took, from the JSON claude -p printed: npm run runs
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from '../src/app.ts';

type Run = { app: string; orm: string; seconds: number; turns: number; usd: number };
const runs: Run[] = JSON.parse(readFileSync(join(root, 'results/runs.json'), 'utf8'));
console.log('app        ORM it used            turns  seconds   cost');
for (const r of runs)
  console.log(
    `${r.app.padEnd(10)} ${r.orm.padEnd(21)}  ${String(r.turns).padStart(5)}  ${String(r.seconds).padStart(7)}  $${r.usd.toFixed(2)}`,
  );
