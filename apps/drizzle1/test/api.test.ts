import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { eq, inArray } from 'drizzle-orm';
import { createApp } from '../src/app.ts';
import { connect } from '../src/db.ts';
import { customers, orderItems, orders, products } from '../src/schema.ts';

const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/drizzle1';
const { pool, db } = connect(DATABASE_URL);
let server: Server;
let base: string;

// The database may hold other data, so tests only look at, and afterwards delete, rows they made.
const made = { products: [] as number[], customers: [] as number[] };

before(async () => {
  execFileSync(process.execPath, [fileURLToPath(new URL('../src/migrate.ts', import.meta.url))], {
    env: { ...process.env, DATABASE_URL },
  });
  server = createApp(db).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  const ownOrders = db.select({ id: orders.id }).from(orders).where(inArray(orders.customerId, made.customers));
  await db.delete(orderItems).where(inArray(orderItems.orderId, ownOrders));
  await db.delete(orders).where(inArray(orders.customerId, made.customers));
  await db.delete(customers).where(inArray(customers.id, made.customers));
  await db.delete(products).where(inArray(products.id, made.products));
  server.close();
  await pool.end();
});

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function expectError(status: number, method: string, path: string, body?: unknown) {
  const res = await call(method, path, body);
  const what = `${method} ${path} ${JSON.stringify(body)}`;
  assert.equal(res.status, status, what);
  assert.deepEqual(Object.keys(res.body), ['error'], what);
  assert.equal(typeof res.body.error, 'string', what);
}

async function product(stock = 10, priceCents = 250) {
  const res = await call('POST', '/products', { name: 'Mug', priceCents, stock });
  assert.equal(res.status, 201);
  made.products.push(res.body.id);
  return res.body;
}

async function customer() {
  const res = await call('POST', '/customers', { name: 'Ada', email: `${randomUUID()}@example.com` });
  assert.equal(res.status, 201);
  made.customers.push(res.body.id);
  return res.body;
}

async function order(customerId: number, ...lines: [productId: number, quantity: number][]) {
  const res = await call('POST', '/orders', {
    customerId,
    items: lines.map(([productId, quantity]) => ({ productId, quantity })),
  });
  assert.equal(res.status, 201);
  return res.body;
}

const stockOf = async (id: number) => (await call('GET', `/products/${id}`)).body.stock;

test('health', async () => {
  assert.equal((await call('GET', '/health')).status, 200);
});

test('unknown routes and malformed JSON give JSON errors', async () => {
  await expectError(404, 'GET', '/nope');
  await expectError(400, 'POST', '/products', '{"name":');
});

describe('products', () => {
  test('create and fetch', async () => {
    const created = await product(3, 199);
    assert.deepEqual(created, { id: created.id, name: 'Mug', priceCents: 199, stock: 3 });
    assert.deepEqual(await call('GET', `/products/${created.id}`), { status: 200, body: created });
  });

  test('unknown and invalid ids', async () => {
    await expectError(404, 'GET', '/products/999999999999');
    for (const id of ['abc', '1.5', '-1', '99999999999999999999']) await expectError(400, 'GET', `/products/${id}`);
  });

  test('invalid bodies', async () => {
    const valid = { name: 'Mug', priceCents: 1, stock: 1 };
    for (const change of [
      { name: '' }, { name: '  ' }, { name: 5 }, { name: 'a\0b' }, { name: undefined },
      { priceCents: -1 }, { priceCents: 1.5 }, { priceCents: '1' }, { priceCents: 2 ** 31 },
      { stock: -1 }, { stock: null }, { stock: 2 ** 31 },
    ]) {
      await expectError(400, 'POST', '/products', { ...valid, ...change });
    }
    await expectError(400, 'POST', '/products');
    await expectError(400, 'POST', '/products', []);
  });
});

describe('customers', () => {
  test('create, and reject a taken email', async () => {
    const created = await customer();
    assert.deepEqual(Object.keys(created), ['id', 'name', 'email']);
    await expectError(409, 'POST', '/customers', { name: 'Eve', email: created.email });
  });

  test('invalid bodies', async () => {
    await expectError(400, 'POST', '/customers', { name: 'Ada', email: 'not-an-email' });
    await expectError(400, 'POST', '/customers', { name: '', email: 'a@example.com' });
    await expectError(400, 'POST', '/customers', { name: 'Ada' });
  });
});

describe('placing orders', () => {
  test('returns the order and takes stock', async () => {
    const [c, a, b] = [await customer(), await product(10, 250), await product(5, 1000)];
    const placed = await order(c.id, [b.id, 1], [a.id, 3]);
    assert.deepEqual(placed, {
      id: placed.id,
      status: 'placed',
      createdAt: new Date(placed.createdAt).toISOString(),
      totalCents: 1750,
      customer: c,
      items: [
        { quantity: 1, unitPriceCents: 1000, product: { id: b.id, name: 'Mug' } },
        { quantity: 3, unitPriceCents: 250, product: { id: a.id, name: 'Mug' } },
      ],
    });
    assert.deepEqual(await call('GET', `/orders/${placed.id}`), { status: 200, body: placed });
    assert.equal(await stockOf(a.id), 7);
    assert.equal(await stockOf(b.id), 4);
  });

  test('keeps the unit price when the product price changes', async () => {
    const [c, p] = [await customer(), await product(10, 250)];
    const placed = await order(c.id, [p.id, 2]);
    await db.update(products).set({ priceCents: 999 }).where(eq(products.id, p.id));
    assert.deepEqual((await call('GET', `/orders/${placed.id}`)).body, placed);
  });

  test('too little stock changes nothing', async () => {
    const [c, a, b] = [await customer(), await product(10), await product(1)];
    await expectError(409, 'POST', '/orders', {
      customerId: c.id,
      items: [{ productId: a.id, quantity: 2 }, { productId: b.id, quantity: 2 }],
    });
    assert.equal(await stockOf(a.id), 10);
    assert.equal(await stockOf(b.id), 1);
    assert.deepEqual((await call('GET', `/orders?customerId=${c.id}`)).body.orders, []);
  });

  test('repeated products count together against stock', async () => {
    const [c, p] = [await customer(), await product(5)];
    const line = { productId: p.id, quantity: 3 };
    await expectError(409, 'POST', '/orders', { customerId: c.id, items: [line, line] });
    const placed = await order(c.id, [p.id, 3], [p.id, 2]);
    assert.equal(placed.items.length, 2);
    assert.equal(await stockOf(p.id), 0);
    await call('POST', `/orders/${placed.id}/cancel`);
    assert.equal(await stockOf(p.id), 5);
  });

  test('unknown customer or product', async () => {
    const [c, p] = [await customer(), await product()];
    const missing = 999_999_999_999;
    await expectError(404, 'POST', '/orders', { customerId: missing, items: [{ productId: p.id, quantity: 1 }] });
    await expectError(404, 'POST', '/orders', {
      customerId: c.id,
      items: [{ productId: p.id, quantity: 1 }, { productId: missing, quantity: 1 }],
    });
    assert.equal(await stockOf(p.id), 10);
  });

  test('invalid bodies', async () => {
    const [c, p] = [await customer(), await product()];
    for (const quantity of [0, -1, 1.5, '1', null]) {
      await expectError(400, 'POST', '/orders', { customerId: c.id, items: [{ productId: p.id, quantity }] });
    }
    await expectError(400, 'POST', '/orders', { customerId: c.id, items: [] });
    await expectError(400, 'POST', '/orders', { customerId: c.id });
    await expectError(400, 'POST', '/orders', { items: [{ productId: p.id, quantity: 1 }] });
  });

  test('totals beyond 32 bits are exact, and beyond safe integers are refused', async () => {
    const max = 2 ** 31 - 1;
    const [c, p] = [await customer(), await product(max, max)];
    assert.equal((await order(c.id, [p.id, 1000])).totalCents, max * 1000);
    assert.equal((await call('GET', `/customers/${c.id}/summary`)).body.totalCents, max * 1000);
    await expectError(400, 'POST', '/orders', { customerId: c.id, items: [{ productId: p.id, quantity: max - 1000 }] });
  });

  test('concurrent orders never oversell or deadlock', async () => {
    const [c, a, b] = [await customer(), await product(10), await product(10)];
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => {
        const items = [{ productId: a.id, quantity: 1 }, { productId: b.id, quantity: 1 }];
        return call('POST', '/orders', { customerId: c.id, items: i % 2 ? items : items.reverse() });
      }),
    );
    assert.equal(results.filter((r) => r.status === 201).length, 10);
    assert.equal(results.filter((r) => r.status === 409).length, 20);
    assert.equal(await stockOf(a.id), 0);
    assert.equal(await stockOf(b.id), 0);
  });
});

describe('cancelling orders', () => {
  test('restores stock once, even under concurrent requests', async () => {
    const [c, p] = [await customer(), await product(10)];
    const placed = await order(c.id, [p.id, 4]);
    const results = await Promise.all(Array.from({ length: 5 }, () => call('POST', `/orders/${placed.id}/cancel`)));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409, 409]);
    const cancelled = results.find((r) => r.status === 200)!.body;
    assert.deepEqual(cancelled, { ...placed, status: 'cancelled' });
    assert.deepEqual((await call('GET', `/orders/${placed.id}`)).body, cancelled);
    assert.equal(await stockOf(p.id), 10);
    await expectError(409, 'POST', `/orders/${placed.id}/cancel`);
  });

  test('unknown and invalid ids', async () => {
    await expectError(404, 'POST', '/orders/999999999999/cancel');
    await expectError(400, 'POST', '/orders/abc/cancel');
    await expectError(404, 'GET', '/orders/999999999999');
    await expectError(400, 'GET', '/orders/abc');
  });
});

describe('listing orders', () => {
  test('pages through newest first, including equal timestamps', async () => {
    const [c, p] = [await customer(), await product(100)];
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) ids.unshift((await order(c.id, [p.id, 1])).id);
    await db.update(orders).set({ createdAt: new Date() }).where(inArray(orders.id, ids.slice(1, 4)));
    await db.update(orders).set({ createdAt: new Date(Date.now() + 1000) }).where(eq(orders.id, ids[0]!));

    const seen: number[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const { status, body } = await call('GET', `/orders?customerId=${c.id}&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      assert.equal(status, 200);
      seen.push(...body.orders.map((o: any) => o.id));
      sizes.push(body.orders.length);
      cursor = body.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, ids);
    assert.deepEqual(sizes, [2, 2, 1]);

    const full = await call('GET', `/orders?customerId=${c.id}&limit=5`);
    assert.equal(full.body.nextCursor, null);
    assert.deepEqual(full.body.orders[4], (await call('GET', `/orders/${ids[4]}`)).body);
  });

  test('defaults to 20', async () => {
    const [c, p] = [await customer(), await product(100)];
    for (let i = 0; i < 21; i++) await order(c.id, [p.id, 1]);
    const { body } = await call('GET', '/orders');
    assert.equal(body.orders.length, 20);
    assert.equal(typeof body.nextCursor, 'string');
  });

  test('filters by customer and status', async () => {
    const [c, other, p] = [await customer(), await customer(), await product(100)];
    const first = await order(c.id, [p.id, 1]);
    const second = await order(c.id, [p.id, 1]);
    await order(other.id, [p.id, 1]);
    await call('POST', `/orders/${first.id}/cancel`);
    const list = async (query: string) =>
      (await call('GET', `/orders?${query}`)).body.orders.map((o: any) => o.id);
    assert.deepEqual(await list(`customerId=${c.id}`), [second.id, first.id]);
    assert.deepEqual(await list(`customerId=${c.id}&status=placed`), [second.id]);
    assert.deepEqual(await list(`customerId=${c.id}&status=cancelled`), [first.id]);
    assert.deepEqual(await list('customerId=999999999999'), []);
    assert.ok((await list('status=cancelled')).includes(first.id));
  });

  test('invalid queries', async () => {
    for (const query of [
      'limit=0', 'limit=101', 'limit=abc', 'limit=', 'limit=1.5', 'limit=1&limit=2',
      'status=shipped', 'customerId=abc', 'cursor=', 'cursor=garbage',
      `cursor=${Buffer.from('999999999999999999.1').toString('base64url')}`,
    ]) {
      await expectError(400, 'GET', `/orders?${query}`);
    }
  });
});

describe('customer summary', () => {
  test('counts placed orders only', async () => {
    const [c, a, b] = [await customer(), await product(100, 250), await product(100, 1000)];
    const summary = () => call('GET', `/customers/${c.id}/summary`);
    assert.deepEqual(await summary(), { status: 200, body: { customerId: c.id, orderCount: 0, totalCents: 0 } });
    await order(c.id, [a.id, 2], [b.id, 1]);
    await order(c.id, [a.id, 1]);
    const dropped = await order(c.id, [b.id, 5]);
    await call('POST', `/orders/${dropped.id}/cancel`);
    assert.deepEqual((await summary()).body, { customerId: c.id, orderCount: 2, totalCents: 1750 });
  });

  test('unknown and invalid ids', async () => {
    await expectError(404, 'GET', '/customers/999999999999/summary');
    await expectError(400, 'GET', '/customers/abc/summary');
  });
});
