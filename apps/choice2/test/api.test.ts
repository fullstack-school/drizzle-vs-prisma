import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { inArray } from 'drizzle-orm';
import { createApp } from '../src/app.ts';
import { connect } from '../src/db.ts';
import { runMigrations } from '../src/migrate.ts';
import { customers, orderItems, orders, products } from '../src/schema.ts';

const db = connect(process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/choice2');
let server: Server;
let base: string;

// The database may hold other data, so tests only rely on, and clean up, their own rows.
const productIds: number[] = [];
const customerIds: number[] = [];

before(async () => {
  await runMigrations(db);
  server = createApp(db).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.closeAllConnections();
  server?.close();
  const own = db.select({ id: orders.id }).from(orders).where(inArray(orders.customerId, customerIds));
  await db.delete(orderItems).where(inArray(orderItems.orderId, own));
  await db.delete(orders).where(inArray(orders.customerId, customerIds));
  await db.delete(customers).where(inArray(customers.id, customerIds));
  await db.delete(products).where(inArray(products.id, productIds));
  await db.$client.end();
});

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const get = (path: string) => call('GET', path);
const post = (path: string, body?: unknown) => call('POST', path, body);

async function expectError(response: ReturnType<typeof call>, status: number, label?: string) {
  const res = await response;
  assert.equal(res.status, status, label);
  assert.deepEqual(Object.keys(res.body), ['error'], label);
  assert.equal(typeof res.body.error, 'string', label);
}

async function newProduct(stock = 10, priceCents = 250) {
  const res = await post('/products', { name: 'Mug', priceCents, stock });
  assert.equal(res.status, 201);
  productIds.push(res.body.id);
  return res.body;
}

async function newCustomer(email = `${randomUUID()}@example.com`) {
  const res = await post('/customers', { name: 'Ada', email });
  assert.equal(res.status, 201);
  customerIds.push(res.body.id);
  return res.body;
}

async function newOrder(customerId: number, ...items: [productId: number, quantity: number][]) {
  const res = await post('/orders', {
    customerId,
    items: items.map(([productId, quantity]) => ({ productId, quantity })),
  });
  assert.equal(res.status, 201);
  return res.body;
}

const stockOf = async (id: number) => (await get(`/products/${id}`)).body.stock;

const MISSING = Number.MAX_SAFE_INTEGER;

test('health', async () => {
  assert.equal((await get('/health')).status, 200);
});

test('products: create and get', async () => {
  const product = await newProduct(3, 999);
  assert.deepEqual(product, { id: product.id, name: 'Mug', priceCents: 999, stock: 3 });
  assert.deepEqual(await get(`/products/${product.id}`), { status: 200, body: product });
  await expectError(get(`/products/${MISSING}`), 404);
  await expectError(get('/products/abc'), 400);
});

test('products: invalid input', async () => {
  const valid = { name: 'Mug', priceCents: 1, stock: 1 };
  for (const bad of [
    { name: '' }, { name: '  ' }, { name: 5 }, { name: 'a\0b' }, { name: undefined },
    { priceCents: -1 }, { priceCents: 1.5 }, { priceCents: '1' }, { priceCents: 2 ** 31 },
    { stock: -1 }, { stock: null }, { stock: 2 ** 31 },
  ]) {
    await expectError(post('/products', { ...valid, ...bad }), 400, JSON.stringify(bad));
  }
  await expectError(post('/products', '{"name":'), 400);
  await expectError(post('/products', []), 400);
  await expectError(post('/products'), 400);
});

test('customers: create, duplicate and invalid emails', async () => {
  const email = `Ada.${randomUUID()}@example.com`;
  const customer = await newCustomer(email);
  assert.deepEqual(customer, { id: customer.id, name: 'Ada', email });
  await expectError(post('/customers', { name: 'Other', email }), 409);
  await expectError(post('/customers', { name: 'Other', email: email.toUpperCase() }), 409);
  await expectError(post('/customers', { name: 'Ada', email: 'nope' }), 400);
  await expectError(post('/customers', { email: 'a@example.com' }), 400);
});

test('orders: create takes stock and returns the full order', async () => {
  const customer = await newCustomer();
  const a = await newProduct(10, 250);
  const b = await newProduct(5, 100);
  const order = await newOrder(customer.id, [b.id, 5], [a.id, 2]);
  assert.deepEqual(order, {
    id: order.id,
    status: 'placed',
    createdAt: new Date(order.createdAt).toISOString(),
    totalCents: 1000,
    customer,
    items: [
      { quantity: 5, unitPriceCents: 100, product: { id: b.id, name: 'Mug' } },
      { quantity: 2, unitPriceCents: 250, product: { id: a.id, name: 'Mug' } },
    ],
  });
  assert.equal(await stockOf(a.id), 8);
  assert.equal(await stockOf(b.id), 0);
  assert.deepEqual(await get(`/orders/${order.id}`), { status: 200, body: order });
  await expectError(get(`/orders/${MISSING}`), 404);
  await expectError(get('/orders/abc'), 400);
});

test('orders: keep the price from when they were placed', async () => {
  const customer = await newCustomer();
  const product = await newProduct(10, 250);
  const order = await newOrder(customer.id, [product.id, 2]);
  await db.update(products).set({ priceCents: 9999 }).where(inArray(products.id, [product.id]));
  assert.deepEqual((await get(`/orders/${order.id}`)).body, order);
});

test('orders: too little stock changes nothing', async () => {
  const customer = await newCustomer();
  const plenty = await newProduct(10);
  const scarce = await newProduct(1);
  await expectError(
    post('/orders', {
      customerId: customer.id,
      items: [{ productId: plenty.id, quantity: 1 }, { productId: scarce.id, quantity: 2 }],
    }),
    409,
  );
  assert.equal(await stockOf(plenty.id), 10);
  assert.equal(await stockOf(scarce.id), 1);
  assert.deepEqual((await get(`/orders?customerId=${customer.id}`)).body.orders, []);
});

test('orders: lines for the same product count together', async () => {
  const customer = await newCustomer();
  const product = await newProduct(5);
  const line = { productId: product.id, quantity: 3 };
  await expectError(post('/orders', { customerId: customer.id, items: [line, line] }), 409);
  const order = await newOrder(customer.id, [product.id, 3], [product.id, 2]);
  assert.equal(order.totalCents, 1250);
  assert.equal(await stockOf(product.id), 0);
  await post(`/orders/${order.id}/cancel`);
  assert.equal(await stockOf(product.id), 5);
});

test('orders: missing customer or product, and invalid input', async () => {
  const customer = await newCustomer();
  const product = await newProduct(10);
  const item = { productId: product.id, quantity: 1 };
  await expectError(post('/orders', { customerId: MISSING, items: [item] }), 404);
  await expectError(
    post('/orders', { customerId: customer.id, items: [item, { productId: MISSING, quantity: 1 }] }),
    404,
  );
  for (const bad of [
    { items: [] }, { items: undefined }, { items: [null] }, { customerId: 'x' },
    { items: [{ ...item, quantity: 0 }] }, { items: [{ ...item, quantity: 1.5 }] },
    { items: [{ quantity: 1 }] },
  ]) {
    await expectError(post('/orders', { customerId: customer.id, items: [item], ...bad }), 400, JSON.stringify(bad));
  }
  assert.equal(await stockOf(product.id), 10);
});

test('orders: concurrent orders never oversell', async () => {
  const customer = await newCustomer();
  const a = await newProduct(5);
  const b = await newProduct(5);
  // Opposite item orders would deadlock if products were locked in request order.
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) => {
      const items = [a, b].map((p) => ({ productId: p.id, quantity: 1 }));
      return post('/orders', { customerId: customer.id, items: i % 2 ? items : items.reverse() });
    }),
  );
  assert.deepEqual(
    results.map((r) => r.status).sort(),
    [...Array(5).fill(201), ...Array(15).fill(409)],
  );
  assert.equal(await stockOf(a.id), 0);
  assert.equal(await stockOf(b.id), 0);
});

test('cancel: restores stock exactly once, even concurrently', async () => {
  const customer = await newCustomer();
  const product = await newProduct(10);
  const order = await newOrder(customer.id, [product.id, 4]);
  const results = await Promise.all(Array.from({ length: 5 }, () => post(`/orders/${order.id}/cancel`)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409, 409]);
  assert.deepEqual(results.find((r) => r.status === 200)!.body, { ...order, status: 'cancelled' });
  assert.equal((await get(`/orders/${order.id}`)).body.status, 'cancelled');
  assert.equal(await stockOf(product.id), 10);
  await expectError(post(`/orders/${order.id}/cancel`), 409);
  await expectError(post(`/orders/${MISSING}/cancel`), 404);
});

test('list: newest first, paginated and filtered', async () => {
  const customer = await newCustomer();
  const product = await newProduct(100);
  // One shared timestamp for some orders: paging must not skip or repeat ties.
  const ids: number[] = [];
  for (let i = 0; i < 5; i++) ids.push((await newOrder(customer.id, [product.id, 1])).id);
  await db.update(orders).set({ createdAt: new Date() }).where(inArray(orders.id, ids.slice(1, 4)));
  await db.update(orders).set({ createdAt: new Date(Date.now() + 1000) }).where(inArray(orders.id, [ids[0]!]));
  await db.update(orders).set({ createdAt: new Date(Date.now() - 1000) }).where(inArray(orders.id, [ids[4]!]));
  const expected = [ids[0], ids[3], ids[2], ids[1], ids[4]];

  const seen: number[] = [];
  const sizes: number[] = [];
  let cursor: string | null = '';
  while (cursor !== null) {
    const query: string = cursor && `&cursor=${encodeURIComponent(cursor)}`;
    const { status, body } = await get(`/orders?customerId=${customer.id}&limit=2${query}`);
    assert.equal(status, 200);
    sizes.push(body.orders.length);
    seen.push(...body.orders.map((o: any) => o.id));
    cursor = body.nextCursor;
  }
  assert.deepEqual(seen, expected);
  assert.deepEqual(sizes, [2, 2, 1]);

  // An exactly full page is still the last one.
  assert.equal((await get(`/orders?customerId=${customer.id}&limit=5`)).body.nextCursor, null);

  await post(`/orders/${ids[2]}/cancel`);
  const cancelled = (await get(`/orders?customerId=${customer.id}&status=cancelled`)).body;
  assert.deepEqual(cancelled.orders, [(await get(`/orders/${ids[2]}`)).body]);
  assert.equal((await get(`/orders?customerId=${customer.id}&status=placed`)).body.orders.length, 4);
});

test('list: default limit is 20, without filters', async () => {
  const customer = await newCustomer();
  const product = await newProduct(100);
  for (let i = 0; i < 21; i++) await newOrder(customer.id, [product.id, 1]);
  const { body } = await get('/orders');
  assert.equal(body.orders.length, 20);
  assert.equal(typeof body.nextCursor, 'string');
});

test('list: invalid query', async () => {
  const cursor = (text: string) => `cursor=${Buffer.from(text).toString('base64url')}`;
  for (const query of [
    'limit=0', 'limit=101', 'limit=x', 'limit=', 'limit=1.5', 'limit=1&limit=2',
    'status=shipped', 'customerId=x', 'customerId=0', 'cursor=junk', 'cursor=',
    cursor('999999999999999.1'), cursor('1.x'),
  ]) {
    await expectError(get(`/orders?${query}`), 400, query);
  }
});

test('summary: counts placed orders only', async () => {
  const customer = await newCustomer();
  const path = `/customers/${customer.id}/summary`;
  assert.deepEqual((await get(path)).body, { customerId: customer.id, orderCount: 0, totalCents: 0 });

  const a = await newProduct(10, 250);
  const b = await newProduct(10, 100);
  await newOrder(customer.id, [a.id, 2], [b.id, 1]);
  await newOrder(customer.id, [b.id, 3]);
  const cancelled = await newOrder(customer.id, [a.id, 1]);
  await post(`/orders/${cancelled.id}/cancel`);
  assert.deepEqual((await get(path)).body, { customerId: customer.id, orderCount: 2, totalCents: 900 });

  await expectError(get(`/customers/${MISSING}/summary`), 404);
  await expectError(get('/customers/x/summary'), 400);
});

test('unknown routes are JSON 404s', async () => {
  await expectError(get('/nope'), 404);
});
