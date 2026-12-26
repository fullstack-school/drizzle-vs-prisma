import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { eq, inArray } from 'drizzle-orm';
import { createApp } from '../src/app.ts';
import { createDb } from '../src/db.ts';
import { runMigrations } from '../src/migrate.ts';
import { customers, orders, products } from '../src/schema.ts';

const db = createDb(process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/drizzle3');
let server: Server;

// The database may hold other data, so the tests only remove what they created.
const createdCustomers: number[] = [];
const createdProducts: number[] = [];

before(async () => {
  await runMigrations(db);
  server = createApp(db).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
});

after(async () => {
  server?.close();
  await db.delete(orders).where(inArray(orders.customerId, createdCustomers));
  await db.delete(customers).where(inArray(customers.id, createdCustomers));
  await db.delete(products).where(inArray(products.id, createdProducts));
  await db.$client.end();
});

async function send(method: string, path: string, rawBody?: string) {
  const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: rawBody,
  });
  return { status: res.status, body: (await res.json()) as any };
}
const get = (path: string) => send('GET', path);
const post = (path: string, body?: unknown) => send('POST', path, JSON.stringify(body));

async function newProduct(fields: { name?: string; priceCents?: number; stock?: number } = {}) {
  const res = await post('/products', { name: 'Mug', priceCents: 500, stock: 10, ...fields });
  assert.equal(res.status, 201);
  createdProducts.push(res.body.id);
  return res.body;
}

async function newCustomer() {
  const res = await post('/customers', { name: 'Ada', email: `${randomUUID()}@example.com` });
  assert.equal(res.status, 201);
  createdCustomers.push(res.body.id);
  return res.body;
}

async function newOrder(customerId: number, ...items: [productId: number, quantity: number][]) {
  const res = await post('/orders', {
    customerId,
    items: items.map(([productId, quantity]) => ({ productId, quantity })),
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

const stockOf = async (id: number) => (await get(`/products/${id}`)).body.stock;

function assertError(res: { status: number; body: any }, status: number) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.deepEqual(Object.keys(res.body), ['error']);
  assert.equal(typeof res.body.error, 'string');
}

test('health', async () => {
  assert.equal((await get('/health')).status, 200);
});

test('products can be created and read', async () => {
  const product = await newProduct({ name: 'Tea', priceCents: 0, stock: 0 });
  assert.deepEqual(product, { id: product.id, name: 'Tea', priceCents: 0, stock: 0 });
  assert.deepEqual(await get(`/products/${product.id}`), { status: 200, body: product });
});

test('customer emails are unique', async () => {
  const customer = await newCustomer();
  assert.deepEqual(Object.keys(customer), ['id', 'name', 'email']);
  assertError(await post('/customers', { name: 'Eve', email: customer.email }), 409);
});

test('placing an order returns it and takes stock', async () => {
  const customer = await newCustomer();
  const mug = await newProduct({ name: 'Mug', priceCents: 500, stock: 10 });
  const tea = await newProduct({ name: 'Tea', priceCents: 250, stock: 3 });
  const order = await newOrder(customer.id, [tea.id, 3], [mug.id, 2]);

  assert.deepEqual(order, {
    id: order.id,
    status: 'placed',
    createdAt: new Date(order.createdAt).toISOString(),
    totalCents: 1750,
    customer,
    items: [
      { quantity: 3, unitPriceCents: 250, product: { id: tea.id, name: 'Tea' } },
      { quantity: 2, unitPriceCents: 500, product: { id: mug.id, name: 'Mug' } },
    ],
  });
  assert.deepEqual(await get(`/orders/${order.id}`), { status: 200, body: order });
  assert.equal(await stockOf(mug.id), 8);
  assert.equal(await stockOf(tea.id), 0);
});

test('an order keeps the price it was placed at', async () => {
  const customer = await newCustomer();
  const product = await newProduct({ priceCents: 500 });
  const order = await newOrder(customer.id, [product.id, 1]);
  await db.update(products).set({ priceCents: 900 }).where(eq(products.id, product.id));
  assert.deepEqual((await get(`/orders/${order.id}`)).body, order);
  assert.equal((await get(`/customers/${customer.id}/summary`)).body.totalCents, 500);
});

test('an order that cannot be filled changes nothing', async () => {
  const customer = await newCustomer();
  const plenty = await newProduct({ stock: 10 });
  const scarce = await newProduct({ stock: 1 });
  const place = (customerId: number, ...productIds: number[]) =>
    post('/orders', { customerId, items: productIds.map((productId) => ({ productId, quantity: 1 })) });

  assertError(await place(customer.id, plenty.id, scarce.id, scarce.id), 409);
  assertError(await place(customer.id, plenty.id, Number.MAX_SAFE_INTEGER), 404);
  assertError(await place(Number.MAX_SAFE_INTEGER, plenty.id), 404);

  assert.equal(await stockOf(plenty.id), 10);
  assert.equal(await stockOf(scarce.id), 1);
  assert.deepEqual((await get(`/orders?customerId=${customer.id}`)).body, { orders: [], nextCursor: null });
});

test('a product listed twice is counted twice', async () => {
  const customer = await newCustomer();
  const product = await newProduct({ stock: 5 });
  const order = await newOrder(customer.id, [product.id, 2], [product.id, 3]);
  assert.equal(order.items.length, 2);
  assert.equal(await stockOf(product.id), 0);
  await post(`/orders/${order.id}/cancel`);
  assert.equal(await stockOf(product.id), 5);
});

test('concurrent orders never oversell or deadlock', async () => {
  const customer = await newCustomer();
  const a = await newProduct({ stock: 10 });
  const b = await newProduct({ stock: 100 });
  const results = await Promise.all(
    Array.from({ length: 30 }, (_, i) => {
      const items = [a, b].map(({ id }) => ({ productId: id, quantity: 1 }));
      return post('/orders', { customerId: customer.id, items: i % 2 ? items : items.reverse() });
    }),
  );
  assert.equal(results.filter((r) => r.status === 201).length, 10);
  assert.equal(results.filter((r) => r.status === 409).length, 20);
  assert.equal(await stockOf(a.id), 0);
  assert.equal(await stockOf(b.id), 90);
});

test('cancelling returns the stock exactly once', async () => {
  const customer = await newCustomer();
  const product = await newProduct({ stock: 10 });
  const order = await newOrder(customer.id, [product.id, 4]);

  const results = await Promise.all(Array.from({ length: 5 }, () => post(`/orders/${order.id}/cancel`)));
  const [ok, ...others] = results.sort((x, y) => x.status - y.status);
  assert.deepEqual(ok, { status: 200, body: { ...order, status: 'cancelled' } });
  for (const res of others) assertError(res, 409);

  assert.equal(await stockOf(product.id), 10);
  assert.equal((await get(`/orders/${order.id}`)).body.status, 'cancelled');
});

test('orders are listed newest first, with filters and pages', async () => {
  const customer = await newCustomer();
  const product = await newProduct({ stock: 100 });
  const placed: any[] = [];
  for (let i = 0; i < 5; i++) placed.unshift(await newOrder(customer.id, [product.id, 1]));
  // Identical timestamps must not make a page skip or repeat an order.
  const createdAt = new Date(placed[1].createdAt);
  const tied = [placed[1], placed[2], placed[3]];
  await db.update(orders).set({ createdAt }).where(inArray(orders.id, tied.map((o) => o.id)));
  for (const order of tied) order.createdAt = createdAt.toISOString();

  const pages: any[][] = [];
  let cursor: string | null = null;
  do {
    const { status, body } = await get(
      `/orders?customerId=${customer.id}&limit=2${cursor ? `&cursor=${cursor}` : ''}`,
    );
    assert.equal(status, 200);
    pages.push(body.orders);
    cursor = body.nextCursor;
  } while (cursor);
  assert.deepEqual(pages.map((p) => p.length), [2, 2, 1]);
  assert.deepEqual(pages.flat(), placed);

  // A last page that is exactly full still has no next cursor.
  assert.equal((await get(`/orders?customerId=${customer.id}&limit=5`)).body.nextCursor, null);

  await post(`/orders/${placed[2].id}/cancel`);
  const ids = async (query: string) => (await get(`/orders?${query}`)).body.orders.map((o: any) => o.id);
  assert.deepEqual(await ids(`customerId=${customer.id}&status=cancelled`), [placed[2].id]);
  assert.equal((await ids(`customerId=${customer.id}&status=placed`)).length, 4);
  assert.ok((await ids('status=cancelled&limit=100')).includes(placed[2].id));
  assert.equal((await ids('')).at(0), placed[0].id);
});

test('the page size defaults to 20', async () => {
  const customer = await newCustomer();
  const product = await newProduct({ stock: 100 });
  for (let i = 0; i < 21; i++) await newOrder(customer.id, [product.id, 1]);
  const { body } = await get(`/orders?customerId=${customer.id}`);
  assert.equal(body.orders.length, 20);
  assert.equal(typeof body.nextCursor, 'string');
});

test('the summary covers placed orders only', async () => {
  const customer = await newCustomer();
  const summary = async () => (await get(`/customers/${customer.id}/summary`)).body;
  assert.deepEqual(await summary(), { customerId: customer.id, orderCount: 0, totalCents: 0 });

  const cheap = await newProduct({ priceCents: 100 });
  // Large enough that the line total does not fit in 32 bits.
  const dear = await newProduct({ priceCents: 2_000_000_000 });
  await newOrder(customer.id, [cheap.id, 1], [dear.id, 2]);
  await newOrder(customer.id, [cheap.id, 2]);
  const cancelled = await newOrder(customer.id, [cheap.id, 5]);
  await post(`/orders/${cancelled.id}/cancel`);
  assert.deepEqual(await summary(), { customerId: customer.id, orderCount: 2, totalCents: 4_000_000_300 });
});

test('things that do not exist are 404', async () => {
  const id = Number.MAX_SAFE_INTEGER;
  for (const path of [`/products/${id}`, `/orders/${id}`, `/customers/${id}/summary`, '/nope']) {
    assertError(await get(path), 404);
  }
  assertError(await post(`/orders/${id}/cancel`), 404);
});

test('invalid input is 400', async (t) => {
  const product = { name: 'Mug', priceCents: 1, stock: 1 };
  const item = { productId: 1, quantity: 1 };
  const bodies: [string, unknown][] = [
    ['/products', undefined],
    ['/products', []],
    ['/products', { ...product, name: '  ' }],
    ['/products', { ...product, name: 'a\0b' }],
    ['/products', { ...product, priceCents: -1 }],
    ['/products', { ...product, priceCents: 1.5 }],
    ['/products', { ...product, priceCents: '1' }],
    ['/products', { ...product, stock: 2 ** 31 }],
    ['/customers', { name: 'Ada' }],
    ['/customers', { name: 'Ada', email: 'nope' }],
    ['/orders', { items: [item] }],
    ['/orders', { customerId: 1 }],
    ['/orders', { customerId: 1, items: [] }],
    ['/orders', { customerId: 1, items: [{ ...item, quantity: 0 }] }],
    ['/orders', { customerId: 1, items: [{ ...item, quantity: 2 ** 31 }] }],
    ['/orders', { customerId: 1, items: [{ ...item, productId: 'x' }] }],
    ['/orders/abc/cancel', undefined],
  ];
  for (const [path, body] of bodies) {
    await t.test(`POST ${path} ${JSON.stringify(body)}`, async () => assertError(await post(path, body), 400));
  }
  await t.test('malformed JSON', async () => assertError(await send('POST', '/products', '{'), 400));

  const encode = (s: string) => Buffer.from(s).toString('base64url');
  const paths = [
    '/products/abc',
    '/products/0',
    '/products/%ZZ',
    '/orders/1.5',
    '/orders/99999999999999999999',
    '/customers/-1/summary',
    '/orders?limit=0',
    '/orders?limit=101',
    '/orders?limit=ten',
    '/orders?limit=',
    '/orders?status=lost',
    '/orders?status=placed&status=placed',
    '/orders?customerId=x',
    '/orders?cursor=garbage',
    `/orders?cursor=${encode('999999999999999.1')}`,
    `/orders?cursor=${encode('1.9999999999999999')}`,
  ];
  for (const path of paths) {
    await t.test(`GET ${path}`, async () => assertError(await get(path), 400));
  }
});
