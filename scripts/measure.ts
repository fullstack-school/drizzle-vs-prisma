// Install size, start time and request time for every app: npm run measure
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appNames as every, freshDatabase, migrate, root } from '../src/app.ts';
import { bundle, installSize, median, startOnce } from '../src/measure.ts';
import { globalSetup, globalTeardown } from '../src/postgres.ts';

await globalSetup();

const appNames = process.argv.slice(2).length ? process.argv.slice(2) : every;
const usesPrisma = (name: string) =>
  'prisma' in
  JSON.parse(readFileSync(join(root, 'apps', name, 'package.json'), 'utf8')).dependencies;
const STARTS = Number(process.env.STARTS ?? 15);
const REQUESTS = Number(process.env.REQUESTS ?? 400);
const round = (n: number) => Math.round(n * 100) / 100;

const urls = new Map<string, string>();
for (const name of appNames) {
  const url = await freshDatabase(`measure_${name.replaceAll('-', '_')}`);
  migrate(name, url);
  urls.set(name, url);
}

type Size = { mb: number; mbWithoutCli: number; bundleKb: number; files: number };
const sizes = new Map<string, Size>();
const queue = [...appNames];
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const { kb, files } = await bundle(name);
      const mb = await installSize(name);
      sizes.set(name, {
        mb,
        mbWithoutCli: usesPrisma(name) ? await installSize(name, 'prisma') : mb,
        bundleKb: kb,
        files,
      });
    }
  }),
);

// One start at a time, with the order rotated each round so no app always goes first.
const starts = new Map(
  appNames.map((n) => [n, { plain: [] as number[], bundled: [] as number[] }]),
);
for (let i = -1; i < STARTS; i++) {
  for (let j = 0; j < appNames.length; j++) {
    const name = appNames[(i + 1 + j) % appNames.length] as string;
    for (const kind of ['plain', 'bundled'] as const) {
      const s = await startOnce(name, urls.get(name) as string, kind === 'bundled');
      s.stop();
      // The first round warms the disk cache.
      if (i >= 0) starts.get(name)?.[kind].push(s.firstQueryMs);
    }
  }
}

// One request at a time, after 100 to warm up: the list of 20 orders with 3 items each, and placing an order.
const requests = new Map<string, { list: number; place: number }>();
for (const name of appNames) {
  const { url, stop } = await startOnce(name, urls.get(name) as string);
  const post = async (path: string, body: unknown) => {
    const r = await fetch(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await r.json();
    if (r.status !== 201) throw new Error(`${name} ${path}: ${r.status}`);
    return json;
  };
  const buyer = await post('/customers', { name: 'Ada', email: 'ada@example.com' });
  const items: { productId: unknown; quantity: number }[] = [];
  for (let i = 0; i < 3; i++) {
    const p = await post('/products', { name: `Mug ${i}`, priceCents: 250, stock: 100_000 });
    items.push({ productId: p.id, quantity: 1 });
  }
  const time = async (request: () => Promise<unknown>) => {
    const ms: number[] = [];
    for (let i = -100; i < REQUESTS; i++) {
      const began = performance.now();
      await request();
      if (i >= 0) ms.push(performance.now() - began);
    }
    return round(median(ms));
  };
  const place = await time(() => post('/orders', { customerId: buyer.id, items }));
  const list = await time(() => fetch(`${url}/orders?limit=20`).then((r) => r.arrayBuffer()));
  stop();
  requests.set(name, { list, place });
}

const range = (v: number[]) => ({
  median: Math.round(median(v)),
  min: Math.round(Math.min(...v)),
  max: Math.round(Math.max(...v)),
});
const results = appNames.map((name) => ({
  app: name,
  ...sizes.get(name),
  start: range(starts.get(name)?.plain ?? []),
  startBundled: range(starts.get(name)?.bundled ?? []),
  ...requests.get(name),
}));
mkdirSync(join(root, 'results'), { recursive: true });
writeFileSync(join(root, 'results/measure.json'), `${JSON.stringify(results, null, 2)}\n`);
console.table(
  results.map((r) => ({
    app: r.app,
    MB: r.mb,
    'MB, no CLI': r.mbWithoutCli,
    'bundle KB': r.bundleKb,
    files: r.files,
    'start ms': r.start.median,
    'bundled ms': r.startBundled.median,
    'list 20 ms': r.list,
    'place ms': r.place,
  })),
);
await globalTeardown();
