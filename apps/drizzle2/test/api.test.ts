import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { inArray, like } from 'drizzle-orm';
import { createApp } from '../src/app.ts';
import { connect, type Db } from '../src/db.ts';
import { customers, orderItems, orders, products } from '../src/schema.ts';

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/drizzle2';

// Everything this run creates carries this tag, so it can be removed without touching other data.
const run = randomUUID();

let db: Db;
let server: Server;
let base: string;

before(async () => {
  execFileSync('npm', ['run', 'migrate'], { env: { ...process.env, DATABASE_URL: databaseUrl } });
  db = connect(databaseUrl);
  server = createApp(db).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.close();
  if (!db) return;
  const ourCustomers = db.select({ id: customers.id }).from(customers).where(like(customers.email, `%@${run}.test`));
  const ourOrders = db.select({ id: orders.id }).from(orders).where(inArray(orders.customerId, ourCustomers));
  await db.delete(orderItems).where(inArray(orderItems.orderId, ourOrders));
  await db.delete(orders).where(inArray(orders.customerId, ourCustomers));
  await db.delete(customers).where(like(customers.email, `%@${run}.test`));
  await db.delete(products).where(like(products.name, `%${run}`));
  await db.$client.end();
});

async function request(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const get = (path: string) => request('GET', path);
const post = (path: string, body?: unknown) => request('POST', path, body);

async function expectError(response: ReturnType<typeof request>, status: number) {
  const { status: actual, body } = await response;
  assert.equal(actual, status, JSON.stringify(body));
  assert.deepEqual(Object.keys(body), ['error']);
  assert.equal(typeof body.error, 'string');
}

async function created(path: string, body: unknown) {
  const res = await post(path, body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
const newProduct = (stock = 10, priceCents = 250) =>
  created('/products', { name: `Mug ${run}`, priceCents, stock });
const newCustomer = () =>
  created('/customers', { name: 'Ada', email: `${randomUUID().slice(0, 8)}@${run}.test` });
const newOrder = (customerId: number, ...items: [productId: number, quantity: number][]) =>
  created('/orders', { customerId, items: items.map(([productId, quantity]) => ({ productId, quantity })) });
const stockOf = async (id: number) => (await get(`/products/${id}`)).body.stock;

const MISSING = Number.MAX_SAFE_INTEGER;

test('GET /health', async () => {
  assert.equal((await get('/health')).status, 200);
});

test('unknown routes and malformed requests get JSON errors', async () => {
  await expectError(get('/nope'), 404);
  await expectError(post('/products', '{"name":'), 400);
  await expectError(post('/products'), 400);
  await expectError(get('/orders/%E0'), 400);
});

describe('products', () => {
  test('create and fetch', async () => {
    const product = await newProduct(3, 1999);
    assert.deepEqual(product, { id: product.id, name: `Mug ${run}`, priceCents: 1999, stock: 3 });
    assert.deepEqual(await get(`/products/${product.id}`), { status: 200, body: product });
  });

  test('404 and 400', async () => {
    await expectError(get(`/products/${MISSING}`), 404);
    for (const id of ['abc', '0', '-1', '1.5', '1e2', '99999999999999999999']) {
      await expectError(get(`/products/${id}`), 400);
    }
  });

  test('rejects invalid bodies', async () => {
    const valid = { name: `Mug ${run}`, priceCents: 1, stock: 1 };
    for (const bad of [
      { name: '' }, { name: '  ' }, { name: 'a\0b' }, { name: 5 }, { name: undefined },
      { priceCents: -1 }, { priceCents: 1.5 }, { priceCents: '1' }, { priceCents: 2 ** 31 },
      { stock: -1 }, { stock: null }, { stock: 2 ** 31 },
    ]) {
      await expectError(post('/products', { ...valid, ...bad }), 400);
    }
  });
});

describe('customers', () => {
  test('create, and 409 on a taken email', async () => {
    const customer = await newCustomer();
    assert.deepEqual(Object.keys(customer).sort(), ['email', 'id', 'name']);
    await expectError(post('/customers', { name: 'Eve', email: customer.email }), 409);
  });

  test('rejects invalid bodies', async () => {
    await expectError(post('/customers', { name: 'Ada', email: 'nope' }), 400);
    await expectError(post('/customers', { email: `x@${run}.test` }), 400);
    await expectError(post('/customers', { name: 'Ada', email: `${'x'.repeat(5000)}@${run}.test` }), 400);
  });
});

describe('placing orders', () => {
  test('returns the full order and takes stock', async () => {
    const [customer, a, b] = [await newCustomer(), await newProduct(10, 250), await newProduct(5, 1000)];
    const order = await newOrder(customer.id, [b.id, 1], [a.id, 3]);
    assert.deepEqual(order, {
      id: order.id,
      status: 'placed',
      createdAt: order.createdAt,
      totalCents: 1750,
      customer,
      items: [
        { quantity: 1, unitPriceCents: 1000, product: { id: b.id, name: b.name } },
        { quantity: 3, unitPriceCents: 250, product: { id: a.id, name: a.name } },
      ],
    });
    assert.equal(new Date(order.createdAt).toISOString(), order.createdAt);
    assert.deepEqual(await get(`/orders/${order.id}`), { status: 200, body: order });
    assert.equal(await stockOf(a.id), 7);
    assert.equal(await stockOf(b.id), 4);
  });

  test('changes nothing when one product is short', async () => {
    const [customer, a, b] = [await newCustomer(), await newProduct(10), await newProduct(1)];
    const items = [{ productId: a.id, quantity: 2 }, { productId: b.id, quantity: 2 }];
    await expectError(post('/orders', { customerId: customer.id, items }), 409);
    assert.equal(await stockOf(a.id), 10);
    assert.equal(await stockOf(b.id), 1);
    assert.deepEqual((await get(`/orders?customerId=${customer.id}`)).body.orders, []);
  });

  test('adds up repeated lines for the same product', async () => {
    const [customer, a] = [await newCustomer(), await newProduct(5)];
    const line = { productId: a.id, quantity: 3 };
    await expectError(post('/orders', { customerId: customer.id, items: [line, line] }), 409);
    const order = await newOrder(customer.id, [a.id, 3], [a.id, 2]);
    assert.equal(order.totalCents, 1250);
    assert.equal(await stockOf(a.id), 0);
    await post(`/orders/${order.id}/cancel`);
    assert.equal(await stockOf(a.id), 5);
  });

  test('handles totals beyond 32 bits', async () => {
    const [customer, a] = [await newCustomer(), await newProduct(10, 2_000_000_000)];
    assert.equal((await newOrder(customer.id, [a.id, 3])).totalCents, 6_000_000_000);
    assert.equal((await get(`/customers/${customer.id}/summary`)).body.totalCents, 6_000_000_000);
  });

  test('404 for a missing customer or product', async () => {
    const [customer, a] = [await newCustomer(), await newProduct()];
    const item = { productId: a.id, quantity: 1 };
    await expectError(post('/orders', { customerId: MISSING, items: [item] }), 404);
    await expectError(
      post('/orders', { customerId: customer.id, items: [item, { productId: MISSING, quantity: 1 }] }),
      404,
    );
    assert.equal(await stockOf(a.id), 10);
  });

  test('rejects invalid bodies', async () => {
    const [customer, a] = [await newCustomer(), await newProduct()];
    const customerId = customer.id;
    for (const body of [
      {}, [], { customerId }, { customerId, items: [] }, { customerId, items: {} },
      { customerId: String(customerId), items: [{ productId: a.id, quantity: 1 }] },
      ...[0, -1, 1.5, '1', null].map((quantity) => ({ customerId, items: [{ productId: a.id, quantity }] })),
      { customerId, items: [{ quantity: 1 }] },
    ]) {
      await expectError(post('/orders', body), 400);
    }
  });

  test('concurrent orders never oversell or deadlock', async () => {
    const [customer, a, b] = [await newCustomer(), await newProduct(10), await newProduct(10)];
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => {
        const ids = i % 2 ? [a.id, b.id] : [b.id, a.id];
        return post('/orders', {
          customerId: customer.id,
          items: ids.map((productId) => ({ productId, quantity: 1 })),
        });
      }),
    );
    const statuses = results.map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 201).length, 10);
    assert.equal(statuses.filter((s) => s === 409).length, 20);
    assert.equal(await stockOf(a.id), 0);
    assert.equal(await stockOf(b.id), 0);
  });
});

describe('cancelling orders', () => {
  test('restores stock once, then 409', async () => {
    const [customer, a] = [await newCustomer(), await newProduct(10)];
    const order = await newOrder(customer.id, [a.id, 4]);
    assert.deepEqual(await post(`/orders/${order.id}/cancel`), {
      status: 200,
      body: { ...order, status: 'cancelled' },
    });
    assert.equal(await stockOf(a.id), 10);
    await expectError(post(`/orders/${order.id}/cancel`), 409);
    assert.equal(await stockOf(a.id), 10);
    assert.equal((await get(`/orders/${order.id}`)).body.status, 'cancelled');
  });

  test('concurrent cancels restore stock once', async () => {
    const [customer, a] = [await newCustomer(), await newProduct(10)];
    const order = await newOrder(customer.id, [a.id, 4]);
    const results = await Promise.all(Array.from({ length: 8 }, () => post(`/orders/${order.id}/cancel`)));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, ...Array(7).fill(409)]);
    assert.equal(await stockOf(a.id), 10);
  });

  test('404 and 400', async () => {
    await expectError(post(`/orders/${MISSING}/cancel`), 404);
    await expectError(post('/orders/abc/cancel'), 400);
    await expectError(get(`/orders/${MISSING}`), 404);
    await expectError(get('/orders/abc'), 400);
  });
});

describe('listing orders', () => {
  const ids = (res: { body: any }) => res.body.orders.map((o: any) => o.id);

  test('pages newest first, including orders created in the same millisecond', async () => {
    const [customer, a] = [await newCustomer(), await newProduct(100)];
    const at = (ms: number) => new Date(Date.UTC(2020, 0, 1, 0, 0, 0, ms));
    // Insertion order differs from creation time, and three orders tie.
    const rows = await db
      .insert(orders)
      .values([5, 1, 3, 3, 3].map((ms) => ({ customerId: customer.id, createdAt: at(ms) })))
      .returning();
    await db.insert(orderItems).values(
      rows.map((o) => ({ orderId: o.id, productId: a.id, quantity: 1, unitPriceCents: 250 })),
    );
    const [r5, r1, r3a, r3b, r3c] = rows.map((r) => r.id);
    const expected = [r5, r3c, r3b, r3a, r1];

    assert.deepEqual(ids(await get(`/orders?customerId=${customer.id}`)), expected);

    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = await get(`/orders?customerId=${customer.id}&limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      assert.equal(res.status, 200);
      seen.push(...ids(res));
      cursor = res.body.nextCursor;
      pages++;
    } while (cursor);
    assert.deepEqual(seen, expected);
    assert.equal(pages, 3);

    // An exactly full last page has no next page.
    assert.equal((await get(`/orders?customerId=${customer.id}&limit=5`)).body.nextCursor, null);
  });

  test('filters are optional and combine; limit defaults to 20', async () => {
    const [customer, other, a] = [await newCustomer(), await newCustomer(), await newProduct(100)];
    const made = [];
    for (let i = 0; i < 21; i++) made.push(await newOrder(customer.id, [a.id, 1]));
    const foreign = await newOrder(other.id, [a.id, 1]);
    const cancelled = (await post(`/orders/${made[3].id}/cancel`)).body;

    const firstPage = await get(`/orders?customerId=${customer.id}`);
    assert.equal(firstPage.body.orders.length, 20);
    assert.deepEqual(firstPage.body.orders[0], made[20]);
    assert.deepEqual((await get(`/orders?customerId=${customer.id}&status=cancelled`)).body, {
      orders: [cancelled],
      nextCursor: null,
    });
    const placed = await get(`/orders?customerId=${customer.id}&status=placed&limit=100`);
    assert.equal(placed.body.orders.length, 20);
    assert.ok(ids(await get('/orders?limit=100')).includes(foreign.id));
    assert.ok(ids(await get('/orders?status=cancelled&limit=100')).includes(cancelled.id));
    assert.deepEqual((await get(`/orders?customerId=${MISSING}`)).body, { orders: [], nextCursor: null });
  });

  test('rejects invalid queries', async () => {
    const forged = (text: string) => `cursor=${Buffer.from(text).toString('base64url')}`;
    for (const query of [
      'limit=0', 'limit=101', 'limit=abc', 'limit=1.5', 'limit=', 'limit=1&limit=2',
      'status=shipped', 'customerId=abc', 'customerId=', 'cursor=garbage', 'cursor=',
      forged('2020-99-01T00:00:00.000Z_1'), forged('2020-01-01T00:00:00.000Z_99999999999999999999'),
    ]) {
      await expectError(get(`/orders?${query}`), 400);
    }
  });
});

test('customer summary counts placed orders only', async () => {
  const [customer, a, b] = [await newCustomer(), await newProduct(10, 250), await newProduct(10, 1000)];
  const summary = () => get(`/customers/${customer.id}/summary`);
  assert.deepEqual((await summary()).body, { customerId: customer.id, orderCount: 0, totalCents: 0 });

  await newOrder(customer.id, [a.id, 2], [b.id, 1]);
  await newOrder(customer.id, [a.id, 1]);
  const cancelled = await newOrder(customer.id, [b.id, 5]);
  await post(`/orders/${cancelled.id}/cancel`);
  assert.deepEqual(await summary(), {
    status: 200,
    body: { customerId: customer.id, orderCount: 2, totalCents: 1750 },
  });

  await expectError(get(`/customers/${MISSING}/summary`), 404);
  await expectError(get('/customers/abc/summary'), 400);
});
