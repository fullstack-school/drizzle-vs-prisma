import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { sql } from 'drizzle-orm';
import { createApp } from '../src/app.ts';
import { connect } from '../src/db.ts';
import { runMigrations } from '../src/migrate.ts';
import { orders } from '../src/schema.ts';

// The tests migrate and use a schema of their own, dropped at the end, so they
// never touch other data in the database.
const connectionString =
  process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/choice3';
const schemaName = `test_${randomUUID().replaceAll('-', '')}`;
const db = connect({ connectionString, options: `-c search_path=${schemaName}` });
let server: Server;
let base: string;

before(async () => {
  await db.execute(sql`create schema ${sql.identifier(schemaName)}`);
  await runMigrations(db, schemaName);
  await runMigrations(db, schemaName); // running again is harmless
  server = createApp(db).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.close();
  await db.execute(sql`drop schema if exists ${sql.identifier(schemaName)} cascade`);
  await db.$client.end();
});

async function request(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const get = (path: string) => request('GET', path);
const post = (path: string, body?: unknown) => request('POST', path, body);

async function expectError(result: ReturnType<typeof request>, status: number, label?: string) {
  const { status: actual, body } = await result;
  assert.equal(actual, status, label);
  assert.deepEqual(Object.keys(body), ['error'], label);
  assert.equal(typeof body.error, 'string', label);
}

async function create(path: string, body: unknown) {
  const res = await post(path, body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
const newProduct = (stock = 10, priceCents = 250) =>
  create('/products', { name: 'Mug', priceCents, stock });
const newCustomer = () => create('/customers', { name: 'Ana', email: `${randomUUID()}@example.com` });
const newOrder = (customerId: number, ...items: [productId: number, quantity: number][]) =>
  create('/orders', { customerId, items: items.map(([productId, quantity]) => ({ productId, quantity })) });
const stockOf = async (id: number) => (await get(`/products/${id}`)).body.stock;

test('health', async () => {
  assert.equal((await get('/health')).status, 200);
});

test('products can be created and read', async () => {
  const product = await newProduct(3, 1999);
  assert.deepEqual(product, { id: product.id, name: 'Mug', priceCents: 1999, stock: 3 });
  assert.deepEqual(await get(`/products/${product.id}`), { status: 200, body: product });
  await expectError(get('/products/999999999999'), 404);
});

test('customer emails are unique, whatever their case', async () => {
  const email = `${randomUUID()}@example.com`;
  const customer = await create('/customers', { name: 'Ana', email });
  assert.deepEqual(customer, { id: customer.id, name: 'Ana', email });
  await expectError(post('/customers', { name: 'Bo', email }), 409);
  await expectError(post('/customers', { name: 'Bo', email: email.toUpperCase() }), 409);
});

test('placing an order takes stock and returns the full order', async () => {
  const customer = await newCustomer();
  const a = await newProduct(10, 250);
  const b = await newProduct(5, 1000);
  const order = await newOrder(customer.id, [b.id, 1], [a.id, 4]);
  assert.deepEqual(order, {
    id: order.id,
    status: 'placed',
    createdAt: new Date(order.createdAt).toISOString(),
    totalCents: 2000,
    customer,
    items: [
      { quantity: 1, unitPriceCents: 1000, product: { id: b.id, name: 'Mug' } },
      { quantity: 4, unitPriceCents: 250, product: { id: a.id, name: 'Mug' } },
    ],
  });
  assert.deepEqual(await get(`/orders/${order.id}`), { status: 200, body: order });
  assert.equal(await stockOf(a.id), 6);
  assert.equal(await stockOf(b.id), 4);
});

test('a rejected order changes nothing', async () => {
  const customer = await newCustomer();
  const a = await newProduct(10);
  const b = await newProduct(1);
  const item = (productId: number, quantity: number) => ({ productId, quantity });
  const attempt = (customerId: number, ...items: object[]) => post('/orders', { customerId, items });

  await expectError(attempt(customer.id, item(a.id, 2), item(b.id, 2)), 409);
  await expectError(attempt(customer.id, item(a.id, 3_000_000_000)), 409);
  await expectError(attempt(customer.id, item(a.id, 1), item(999_999_999, 1)), 404);
  await expectError(attempt(999_999_999, item(a.id, 1)), 404);

  assert.equal(await stockOf(a.id), 10);
  assert.equal(await stockOf(b.id), 1);
  assert.deepEqual((await get(`/orders?customerId=${customer.id}`)).body, { orders: [], nextCursor: null });
});

test('a product on several lines is counted in total', async () => {
  const customer = await newCustomer();
  const p = await newProduct(5);
  const items = (q: number) => [{ productId: p.id, quantity: 3 }, { productId: p.id, quantity: q }];
  await expectError(post('/orders', { customerId: customer.id, items: items(3) }), 409);
  const order = await create('/orders', { customerId: customer.id, items: items(2) });
  assert.equal(order.items.length, 2);
  assert.equal(await stockOf(p.id), 0);
  await post(`/orders/${order.id}/cancel`);
  assert.equal(await stockOf(p.id), 5);
});

test('totals beyond 32 bits are exact', async () => {
  const customer = await newCustomer();
  const p = await newProduct(2_147_483_647, 2_000_000_000);
  assert.equal((await newOrder(customer.id, [p.id, 3])).totalCents, 6_000_000_000);
  assert.equal((await get(`/customers/${customer.id}/summary`)).body.totalCents, 6_000_000_000);
  await expectError(
    post('/orders', { customerId: customer.id, items: [{ productId: p.id, quantity: 2_000_000_000 }] }),
    400,
  );
});

test('cancelling restores stock, once', async () => {
  const customer = await newCustomer();
  const p = await newProduct(10);
  const order = await newOrder(customer.id, [p.id, 4]);
  assert.deepEqual(await post(`/orders/${order.id}/cancel`), {
    status: 200,
    body: { ...order, status: 'cancelled' },
  });
  assert.equal(await stockOf(p.id), 10);
  await expectError(post(`/orders/${order.id}/cancel`), 409);
  assert.equal(await stockOf(p.id), 10);
  await expectError(post('/orders/999999999/cancel'), 404);
});

test('concurrent orders never oversell', async () => {
  const customer = await newCustomer();
  const a = await newProduct(5);
  const b = await newProduct(100);
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) => {
      const items = [{ productId: a.id, quantity: 1 }, { productId: b.id, quantity: 1 }];
      if (i % 2) items.reverse(); // opposite orders would deadlock without ordered locking
      return post('/orders', { customerId: customer.id, items });
    }),
  );
  const count = (status: number) => results.filter((r) => r.status === status).length;
  assert.deepEqual([count(201), count(409)], [5, 15]);
  assert.equal(await stockOf(a.id), 0);
  assert.equal(await stockOf(b.id), 95);
});

test('concurrent cancels restore stock once', async () => {
  const customer = await newCustomer();
  const p = await newProduct(10);
  const order = await newOrder(customer.id, [p.id, 4]);
  const results = await Promise.all(Array.from({ length: 8 }, () => post(`/orders/${order.id}/cancel`)));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 7);
  assert.equal(await stockOf(p.id), 10);
});

test('orders are listed newest first, page by page, with filters', async () => {
  const [ana, bo] = [await newCustomer(), await newCustomer()];
  const p = await newProduct(100);
  const placed: any[] = [];
  for (let i = 0; i < 5; i++) placed.unshift(await newOrder(ana.id, [p.id, 1]));
  const other = await newOrder(bo.id, [p.id, 1]);
  // Give Ana's orders one shared timestamp, so that pages must break ties by id.
  await db.update(orders).set({ createdAt: new Date() }).where(sql`${orders.customerId} = ${ana.id}`);
  const ids = placed.map((o) => o.id);

  const seen: number[] = [];
  const sizes: number[] = [];
  let cursor: string | null = null;
  do {
    const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : '';
    const { status, body } = await get(`/orders?customerId=${ana.id}&limit=2${query}`);
    assert.equal(status, 200);
    seen.push(...body.orders.map((o: any) => o.id));
    sizes.push(body.orders.length);
    cursor = body.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, ids);
  assert.deepEqual(sizes, [2, 2, 1]);

  // A page that ends exactly at the last order is the last page.
  assert.equal((await get(`/orders?customerId=${ana.id}&limit=5`)).body.nextCursor, null);

  await post(`/orders/${ids[2]}/cancel`);
  const cancelled = (await get(`/orders?customerId=${ana.id}&status=cancelled`)).body.orders;
  assert.deepEqual(cancelled, [(await get(`/orders/${ids[2]}`)).body]);
  const stillPlaced = (await get(`/orders?customerId=${ana.id}&status=placed`)).body.orders;
  assert.deepEqual(stillPlaced.map((o: any) => o.id), ids.toSpliced(2, 1));

  const all = (await get('/orders?limit=100')).body.orders;
  assert.ok(all.some((o: any) => o.id === other.id) && all.some((o: any) => o.id === ids[0]));
  const times = all.map((o: any) => Date.parse(o.createdAt));
  assert.deepEqual(times, times.toSorted((x: number, y: number) => y - x));
});

test('pages hold 20 orders by default', async () => {
  const customer = await newCustomer();
  const p = await newProduct(100);
  for (let i = 0; i < 21; i++) await newOrder(customer.id, [p.id, 1]);
  const { body } = await get(`/orders?customerId=${customer.id}`);
  assert.equal(body.orders.length, 20);
  assert.equal(typeof body.nextCursor, 'string');
});

test('the summary covers placed orders only', async () => {
  const customer = await newCustomer();
  const summary = async () => (await get(`/customers/${customer.id}/summary`)).body;
  assert.deepEqual(await summary(), { customerId: customer.id, orderCount: 0, totalCents: 0 });
  const a = await newProduct(100, 250);
  const b = await newProduct(100, 100);
  await newOrder(customer.id, [a.id, 2], [b.id, 1]);
  await newOrder(customer.id, [b.id, 3]);
  const dropped = await newOrder(customer.id, [a.id, 10]);
  await post(`/orders/${dropped.id}/cancel`);
  assert.deepEqual(await summary(), { customerId: customer.id, orderCount: 2, totalCents: 900 });
  await expectError(get('/customers/999999999/summary'), 404);
});

test('invalid input is a 400', async () => {
  const product = { name: 'Mug', priceCents: 1, stock: 1 };
  const customer = { name: 'Ana', email: 'ana@example.com' };
  const item = { productId: 1, quantity: 1 };
  const cursorOf = (s: string) => Buffer.from(s).toString('base64url');
  const posts: [string, unknown][] = [
    ['/products', undefined],
    ['/products', '{"name":'],
    ['/products', []],
    ['/products', { ...product, name: '  ' }],
    ['/products', { ...product, name: 'a\0b' }],
    ['/products', { ...product, priceCents: -1 }],
    ['/products', { ...product, priceCents: 1.5 }],
    ['/products', { ...product, priceCents: '1' }],
    ['/products', { ...product, stock: 2_147_483_648 }],
    ['/products', { ...product, stock: undefined }],
    ['/customers', { ...customer, name: undefined }],
    ['/customers', { ...customer, email: 'nope' }],
    ['/customers', { ...customer, email: `${'a'.repeat(5000)}@example.com` }],
    ['/orders', { customerId: 1 }],
    ['/orders', { customerId: 1, items: [] }],
    ['/orders', { customerId: '1', items: [item] }],
    ['/orders', { customerId: 1, items: [{ ...item, quantity: 0 }] }],
    ['/orders', { customerId: 1, items: [{ ...item, quantity: 1.5 }] }],
    ['/orders', { customerId: 1, items: [null] }],
    ['/orders/abc/cancel', undefined],
  ];
  for (const [path, body] of posts) {
    await expectError(post(path, body), 400, `POST ${path} ${JSON.stringify(body)}`);
  }
  const gets = [
    '/products/abc',
    '/products/0',
    '/products/%E0',
    '/orders/1.5',
    '/orders/99999999999999999999',
    '/customers/abc/summary',
    '/orders?limit=0',
    '/orders?limit=101',
    '/orders?limit=ten',
    '/orders?limit=',
    '/orders?limit=1&limit=2',
    '/orders?status=shipped',
    '/orders?customerId=abc',
    '/orders?cursor=garbage',
    '/orders?cursor=',
    `/orders?cursor=${cursorOf('999999999999999999.1')}`,
    `/orders?cursor=${cursorOf('1.99999999999999999999')}`,
  ];
  for (const path of gets) await expectError(get(path), 400, `GET ${path}`);
});

test('unknown endpoints are a JSON 404', async () => {
  await expectError(get('/nope'), 404);
});
