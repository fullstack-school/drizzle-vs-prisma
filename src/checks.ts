// The hidden checks. The agents never saw them. Each is a sentence of the prompt turned into HTTP requests.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Answer, App } from './app.ts';

export type Check = { name: string; run: (app: App) => Promise<void> };

let n = 0;
export async function customer(app: App) {
  const email = `ada-${randomUUID()}@example.com`;
  const r = await app.api('POST', '/customers', { name: 'Ada', email });
  assert.equal(r.status, 201);
  return r.body;
}
export async function product(app: App, stock = 10, priceCents = 250) {
  const r = await app.api('POST', '/products', { name: `Mug ${++n}`, priceCents, stock });
  assert.equal(r.status, 201);
  return r.body;
}
export const order = (app: App, customerId: unknown, ...lines: [unknown, number][]) =>
  app.api('POST', '/orders', {
    customerId,
    items: lines.map(([productId, quantity]) => ({ productId, quantity })),
  });
const stockOf = async (app: App, id: unknown) =>
  (await app.api('GET', `/products/${id}`)).body.stock;
const missing = (id: unknown) => {
  if (typeof id === 'number') return 2_000_000_000;
  return /^\d+$/.test(String(id)) ? '2000000000' : randomUUID();
};
const statuses = (answers: Answer[]) => answers.map((r) => r.status).sort();
const times = (count: number, status: number): number[] => Array(count).fill(status);
const idsOf = (orders: { id: unknown }[]) => orders.map((o) => o.id);
const together = (count: number, request: (i: number) => Promise<Answer>) =>
  Promise.all(Array.from({ length: count }, (_, i) => request(i)));

export const checks: Check[] = [
  {
    name: 'an order has the shape the prompt gives, with its total and its customer',
    run: async (app) => {
      const c = await customer(app);
      const [a, b] = [await product(app, 5, 250), await product(app, 5, 1000)];
      const r = await order(app, c.id, [a.id, 2], [b.id, 1]);
      assert.equal(r.status, 201);
      assert.equal(r.body.totalCents, 1500);
      assert.equal(r.body.status, 'placed');
      assert.deepEqual(r.body.customer, c);
      assert.ok(!Number.isNaN(Date.parse(r.body.createdAt)));
      const byPrice = (x: { unitPriceCents: number }, y: { unitPriceCents: number }) =>
        x.unitPriceCents - y.unitPriceCents;
      assert.deepEqual([...r.body.items].sort(byPrice), [
        { quantity: 2, unitPriceCents: 250, product: { id: a.id, name: a.name } },
        { quantity: 1, unitPriceCents: 1000, product: { id: b.id, name: b.name } },
      ]);
      const read = await app.api('GET', `/orders/${r.body.id}`);
      assert.equal(read.status, 200);
      assert.deepEqual(read.body.items.sort(byPrice), r.body.items.sort(byPrice));
      assert.equal(read.body.totalCents, 1500);
    },
  },
  {
    name: 'an order takes its quantities out of stock',
    run: async (app) => {
      const [c, p] = [await customer(app), await product(app, 10)];
      await order(app, c.id, [p.id, 3]);
      assert.equal(await stockOf(app, p.id), 7);
    },
  },
  {
    name: 'too little stock of one product is a 409 and takes nothing from the others',
    run: async (app) => {
      const c = await customer(app);
      const [a, b] = [await product(app, 10), await product(app, 1)];
      assert.equal((await order(app, c.id, [a.id, 2], [b.id, 2])).status, 409);
      assert.equal(await stockOf(app, a.id), 10);
      assert.equal(await stockOf(app, b.id), 1);
      const list = await app.api('GET', `/orders?customerId=${c.id}`);
      assert.deepEqual(list.body.orders, []);
    },
  },
  // #region oversell
  {
    name: '20 simultaneous orders for a stock of 5 sell exactly 5',
    run: async (app) => {
      const [c, p] = [await customer(app), await product(app, 5)];
      const answers = await together(20, () => order(app, c.id, [p.id, 1]));
      assert.deepEqual(statuses(answers), [...times(5, 201), ...times(15, 409)]);
      assert.equal(await stockOf(app, p.id), 0);
    },
  },
  // #endregion
  {
    name: 'simultaneous orders for the same two products in opposite order all succeed',
    run: async (app) => {
      const c = await customer(app);
      const [a, b] = [await product(app, 100), await product(app, 100)];
      const answers = await together(20, (i) =>
        i % 2 ? order(app, c.id, [a.id, 1], [b.id, 1]) : order(app, c.id, [b.id, 1], [a.id, 1]),
      );
      assert.deepEqual(statuses(answers), times(20, 201));
      assert.equal(await stockOf(app, a.id), 80);
    },
  },
  {
    name: 'the same product on two lines never oversells',
    run: async (app) => {
      const [c, p] = [await customer(app), await product(app, 3)];
      const r = await order(app, c.id, [p.id, 2], [p.id, 2]);
      assert.ok([400, 409].includes(r.status), `got ${r.status}`);
      assert.equal(await stockOf(app, p.id), 3);
    },
  },
  {
    name: 'cancelling puts the stock back once, and a second cancel is a 409',
    run: async (app) => {
      const [c, p] = [await customer(app), await product(app, 5)];
      const { id } = (await order(app, c.id, [p.id, 2])).body;
      const r = await app.api('POST', `/orders/${id}/cancel`);
      assert.equal(r.status, 200);
      assert.equal(r.body.status, 'cancelled');
      assert.equal(await stockOf(app, p.id), 5);
      assert.equal((await app.api('POST', `/orders/${id}/cancel`)).status, 409);
      assert.equal(await stockOf(app, p.id), 5);
    },
  },
  {
    name: '10 simultaneous cancels of one order put the stock back once',
    run: async (app) => {
      const [c, p] = [await customer(app), await product(app, 5)];
      const { id } = (await order(app, c.id, [p.id, 2])).body;
      const answers = await together(10, () => app.api('POST', `/orders/${id}/cancel`));
      assert.deepEqual(statuses(answers), [200, ...times(9, 409)]);
      assert.equal(await stockOf(app, p.id), 5);
    },
  },
  {
    name: 'pages walk every order once, newest first, and end on a null cursor',
    run: async (app) => {
      const [c, p] = [await customer(app), await product(app, 100)];
      const ids: unknown[] = [];
      for (let i = 0; i < 7; i++) ids.unshift((await order(app, c.id, [p.id, 1])).body.id);
      assert.deepEqual(await walk(app, c.id, 3), ids);
      const exact = await app.api('GET', `/orders?customerId=${c.id}&limit=7`);
      assert.equal(exact.body.nextCursor, null);
    },
  },
  {
    name: 'orders placed at the same moment are neither skipped nor repeated across pages',
    run: async (app) => {
      const [c, p] = [await customer(app), await product(app, 100)];
      const made = await together(30, () => order(app, c.id, [p.id, 1]));
      const seen = await walk(app, c.id, 4);
      assert.deepEqual([...seen].sort(), idsOf(made.map((r) => r.body)).sort());
    },
  },
  {
    name: 'an order placed between two pages does not shift the next page',
    run: async (app) => {
      const [c, p] = [await customer(app), await product(app, 100)];
      const ids: unknown[] = [];
      for (let i = 0; i < 4; i++) ids.unshift((await order(app, c.id, [p.id, 1])).body.id);
      const path = `/orders?customerId=${c.id}&limit=2`;
      const first = (await app.api('GET', path)).body;
      await order(app, c.id, [p.id, 1]);
      const cursor = encodeURIComponent(first.nextCursor);
      const second = (await app.api('GET', `${path}&cursor=${cursor}`)).body;
      assert.deepEqual(idsOf([...first.orders, ...second.orders]), ids);
    },
  },
  {
    name: 'the list filters by status and by customer, with every item on each order',
    run: async (app) => {
      const [c, other] = [await customer(app), await customer(app)];
      const [a, b] = [await product(app, 50), await product(app, 50)];
      const kept = (await order(app, c.id, [a.id, 1], [b.id, 2])).body;
      const gone = (await order(app, c.id, [a.id, 1])).body;
      await order(app, other.id, [a.id, 1]);
      await app.api('POST', `/orders/${gone.id}/cancel`);
      const list = async (status: string) =>
        (await app.api('GET', `/orders?customerId=${c.id}&status=${status}`)).body.orders;
      const placed = await list('placed');
      assert.deepEqual(idsOf(placed), [kept.id]);
      assert.equal(placed[0].items.length, 2);
      assert.equal(placed[0].totalCents, kept.totalCents);
      assert.deepEqual(idsOf(await list('cancelled')), [gone.id]);
    },
  },
  {
    name: 'a summary counts placed orders only, as numbers, and is zero for a new customer',
    run: async (app) => {
      const [c, p] = [await customer(app), await product(app, 50, 300)];
      const summary = async () => (await app.api('GET', `/customers/${c.id}/summary`)).body;
      assert.deepEqual(await summary(), { customerId: c.id, orderCount: 0, totalCents: 0 });
      await order(app, c.id, [p.id, 2]);
      await order(app, c.id, [p.id, 1]);
      const gone = (await order(app, c.id, [p.id, 5])).body;
      await app.api('POST', `/orders/${gone.id}/cancel`);
      assert.deepEqual(await summary(), { customerId: c.id, orderCount: 2, totalCents: 900 });
    },
  },
  {
    name: 'a taken email is a 409, also when five sign-ups arrive together',
    run: async (app) => {
      const body = { name: 'Bo', email: `${randomUUID()}@example.com` };
      const answers = await together(5, () => app.api('POST', '/customers', body));
      assert.deepEqual(statuses(answers), [201, ...times(4, 409)]);
    },
  },
  {
    name: 'an unknown customer, product or order is a 404 with an error message',
    run: async (app) => {
      const [c, p] = [await customer(app), await product(app)];
      const o = (await order(app, c.id, [p.id, 1])).body;
      const answers = [
        await order(app, missing(c.id), [p.id, 1]),
        await order(app, c.id, [missing(p.id), 1]),
        await app.api('GET', `/orders/${missing(o.id)}`),
        await app.api('POST', `/orders/${missing(o.id)}/cancel`),
        await app.api('GET', `/customers/${missing(c.id)}/summary`),
        await app.api('GET', `/products/${missing(p.id)}`),
      ];
      assert.deepEqual(statuses(answers), times(6, 404));
      for (const r of answers) assert.equal(typeof r.body.error, 'string');
    },
  },
  {
    name: 'invalid input is a 400, never a 500',
    run: async (app) => {
      const [c, p] = [await customer(app), await product(app)];
      const requests: [string, string, unknown?][] = [
        ['POST', '/products', { name: 'x', priceCents: -1, stock: 1 }],
        ['POST', '/products', { name: 'x', priceCents: 1.5, stock: 1 }],
        ['POST', '/customers', { name: 'x' }],
        ['POST', '/orders', { customerId: c.id, items: [] }],
        ['POST', '/orders', { customerId: c.id, items: [{ productId: p.id, quantity: 0 }] }],
        ['POST', '/orders', { customerId: c.id, items: [{ productId: p.id, quantity: -1 }] }],
        ['GET', '/orders?limit=0'],
        ['GET', '/orders?limit=101'],
        ['GET', '/orders?limit=abc'],
        ['GET', '/orders?status=shipped'],
        ['GET', '/orders?cursor=not-a-cursor'],
        ['GET', '/orders/not-an-id'],
      ];
      for (const [method, path, body] of requests) {
        const r = await app.api(method, path, body);
        assert.equal(r.status, 400, `${method} ${path} ${JSON.stringify(body) ?? ''}`);
      }
    },
  },
];

async function walk(app: App, customerId: unknown, limit: number): Promise<unknown[]> {
  const ids: unknown[] = [];
  let path = `/orders?customerId=${customerId}&limit=${limit}`;
  for (let page = 0; page < 40; page++) {
    const r = await app.api('GET', path);
    assert.equal(r.status, 200);
    ids.push(...idsOf(r.body.orders));
    if (r.body.nextCursor === null) return ids;
    const cursor = encodeURIComponent(r.body.nextCursor);
    path = `/orders?customerId=${customerId}&limit=${limit}&cursor=${cursor}`;
  }
  throw new Error('the cursor never reached null');
}
