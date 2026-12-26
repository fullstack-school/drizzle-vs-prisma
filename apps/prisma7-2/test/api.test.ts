import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { createApp } from '../src/app.ts';
import { createPrisma, type PrismaClient } from '../src/db.ts';

// Tests run in a throwaway schema of the configured database, so existing data is untouched.
const schema = `test_${process.pid}_${Date.now()}`;
const url = new URL(
  process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/prisma7_2',
);
url.searchParams.set('schema', schema);

let prisma: PrismaClient;
let server: Server;
let base: string;

before(async () => {
  prisma = createPrisma(url.href);
  execFileSync('npm', ['run', 'migrate'], {
    env: { ...process.env, DATABASE_URL: url.href },
    stdio: 'pipe',
  });
  server = createApp(prisma).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.close();
  await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await prisma.$disconnect();
});

async function call(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const json: any = await res.json();
  if (res.status >= 400) {
    assert.deepEqual(Object.keys(json), ['error']);
    assert.equal(typeof json.error, 'string');
  }
  return { status: res.status, body: json };
}

async function create(path: string, body: unknown) {
  const res = await call('POST', path, body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

let emails = 0;
const newCustomer = () => create('/customers', { name: 'Ada', email: `c${++emails}@example.com` });
const newProduct = (stock = 10, priceCents = 250) =>
  create('/products', { name: 'Mug', priceCents, stock });
const stockOf = async (id: number) => (await call('GET', `/products/${id}`)).body.stock;

test('health', async () => {
  assert.equal((await call('GET', '/health')).status, 200);
});

test('products: create and read', async () => {
  const product = await newProduct(3, 199);
  assert.deepEqual(product, { id: product.id, name: 'Mug', priceCents: 199, stock: 3 });
  assert.deepEqual(await call('GET', `/products/${product.id}`), { status: 200, body: product });
  assert.equal((await call('GET', '/products/999999')).status, 404);
});

test('customers: create, and 409 on a taken email', async () => {
  const input = { name: 'Bob', email: 'bob@example.com' };
  const customer = await create('/customers', input);
  assert.deepEqual(customer, { id: customer.id, ...input });
  assert.equal((await call('POST', '/customers', input)).status, 409);
});

test('orders: create takes stock and returns the full order', async () => {
  const customer = await newCustomer();
  const [a, b] = [await newProduct(10, 250), await newProduct(5, 1000)];
  const order = await create('/orders', {
    customerId: customer.id,
    items: [
      { productId: b.id, quantity: 1 },
      { productId: a.id, quantity: 3 },
    ],
  });
  assert.ok(Math.abs(Date.parse(order.createdAt) - Date.now()) < 60_000);
  assert.deepEqual(order, {
    id: order.id,
    status: 'placed',
    createdAt: order.createdAt,
    totalCents: 1750,
    customer,
    items: [
      { quantity: 1, unitPriceCents: 1000, product: { id: b.id, name: 'Mug' } },
      { quantity: 3, unitPriceCents: 250, product: { id: a.id, name: 'Mug' } },
    ],
  });
  assert.deepEqual(await call('GET', `/orders/${order.id}`), { status: 200, body: order });
  assert.equal(await stockOf(a.id), 7);
  assert.equal(await stockOf(b.id), 4);
  assert.equal((await call('GET', '/orders/999999')).status, 404);
});

test('orders: keep the unit price of the time of the order', async () => {
  const [customer, product] = [await newCustomer(), await newProduct(5, 100)];
  const items = [{ productId: product.id, quantity: 2 }];
  const order = await create('/orders', { customerId: customer.id, items });
  await prisma.product.update({ where: { id: product.id }, data: { priceCents: 999 } });
  assert.deepEqual((await call('GET', `/orders/${order.id}`)).body, order);
});

test('orders: too little stock is a 409 and changes nothing', async () => {
  const customer = await newCustomer();
  const [a, b] = [await newProduct(10), await newProduct(1)];
  const res = await call('POST', '/orders', {
    customerId: customer.id,
    items: [
      { productId: a.id, quantity: 2 },
      { productId: b.id, quantity: 2 },
    ],
  });
  assert.equal(res.status, 409);
  assert.equal(await stockOf(a.id), 10);
  assert.equal(await stockOf(b.id), 1);
  assert.deepEqual((await call('GET', `/orders?customerId=${customer.id}`)).body.orders, []);
});

test('orders: a product repeated across items counts once against stock', async () => {
  const [customer, product] = [await newCustomer(), await newProduct(5)];
  const order = (...quantities: number[]) =>
    call('POST', '/orders', {
      customerId: customer.id,
      items: quantities.map((quantity) => ({ productId: product.id, quantity })),
    });
  assert.equal((await order(3, 3)).status, 409);
  assert.equal((await order(2147483647, 2147483647)).status, 409);
  const placed = await order(3, 2);
  assert.equal(placed.status, 201);
  assert.equal(await stockOf(product.id), 0);
  await call('POST', `/orders/${placed.body.id}/cancel`);
  assert.equal(await stockOf(product.id), 5);
});

test('orders: unknown customer or product is a 404 and changes nothing', async () => {
  const [customer, product] = [await newCustomer(), await newProduct(5)];
  const item = { productId: product.id, quantity: 1 };
  const missing = { productId: 999999, quantity: 1 };
  assert.equal((await call('POST', '/orders', { customerId: 999999, items: [item] })).status, 404);
  const res = await call('POST', '/orders', { customerId: customer.id, items: [item, missing] });
  assert.equal(res.status, 404);
  assert.equal(await stockOf(product.id), 5);
});

test('orders: concurrent orders never oversell or deadlock', async () => {
  const customer = await newCustomer();
  const [a, b] = [await newProduct(20), await newProduct(20)];
  const results = await Promise.all(
    Array.from({ length: 60 }, (_, i) => {
      const items = [a, b].map(({ id }) => ({ productId: id, quantity: 1 }));
      if (i % 2) items.reverse();
      return call('POST', '/orders', { customerId: customer.id, items });
    }),
  );
  assert.equal(results.filter((r) => r.status === 201).length, 20);
  assert.equal(results.filter((r) => r.status === 409).length, 40);
  assert.equal(await stockOf(a.id), 0);
  assert.equal(await stockOf(b.id), 0);
});

test('cancel: restocks exactly once, even when requested concurrently', async () => {
  const [customer, product] = [await newCustomer(), await newProduct(10)];
  const items = [{ productId: product.id, quantity: 4 }];
  const order = await create('/orders', { customerId: customer.id, items });
  const results = await Promise.all(
    Array.from({ length: 8 }, () => call('POST', `/orders/${order.id}/cancel`)),
  );
  const ok = results.filter((r) => r.status === 200);
  assert.equal(ok.length, 1);
  assert.deepEqual(ok[0]!.body, { ...order, status: 'cancelled' });
  assert.equal(results.filter((r) => r.status === 409).length, 7);
  assert.equal(await stockOf(product.id), 10);
  assert.equal((await call('GET', `/orders/${order.id}`)).body.status, 'cancelled');
  assert.equal((await call('POST', '/orders/999999/cancel')).status, 404);
});

test('list: newest first, filtered and paginated', async () => {
  const [customer, other, product] = [await newCustomer(), await newCustomer(), await newProduct(99)];
  const items = [{ productId: product.id, quantity: 1 }];
  const placed: any[] = [];
  for (let i = 0; i < 5; i++) {
    placed.unshift(await create('/orders', { customerId: customer.id, items }));
  }
  const otherOrder = await create('/orders', { customerId: other.id, items });
  // Give three orders the same timestamp, so that page boundaries fall inside a tie.
  const createdAt = new Date(placed[2].createdAt);
  const tied = placed.slice(1, 4);
  await prisma.order.updateMany({
    where: { id: { in: tied.map((o) => o.id) } },
    data: { createdAt },
  });
  for (const o of tied) o.createdAt = createdAt.toISOString();

  const pages: any[][] = [];
  let cursor: string | null = null;
  do {
    const query: string = cursor ? `&cursor=${cursor}` : '';
    const res = await call('GET', `/orders?customerId=${customer.id}&limit=2${query}`);
    assert.equal(res.status, 200);
    pages.push(res.body.orders);
    cursor = res.body.nextCursor;
  } while (cursor);
  assert.deepEqual(pages.map((p) => p.length), [2, 2, 1]);
  assert.deepEqual(pages.flat(), placed);

  // A page that is exactly full is still the last one.
  const full = await call('GET', `/orders?customerId=${customer.id}&limit=5`);
  assert.equal(full.body.nextCursor, null);

  const cancelled = (await call('POST', `/orders/${placed[1].id}/cancel`)).body;
  const byStatus = (status: string) =>
    call('GET', `/orders?customerId=${customer.id}&status=${status}`).then((r) => r.body.orders);
  assert.deepEqual(await byStatus('cancelled'), [cancelled]);
  assert.deepEqual(await byStatus('placed'), placed.filter((o) => o.id !== cancelled.id));

  const all = await call('GET', '/orders?limit=1');
  assert.deepEqual(all.body.orders, [otherOrder]);
});

test('list: default limit is 20', async () => {
  const [customer, product] = [await newCustomer(), await newProduct(99)];
  const items = [{ productId: product.id, quantity: 1 }];
  await Promise.all(
    Array.from({ length: 21 }, () => create('/orders', { customerId: customer.id, items })),
  );
  const { body } = await call('GET', `/orders?customerId=${customer.id}`);
  assert.equal(body.orders.length, 20);
  assert.equal(typeof body.nextCursor, 'string');
});

test('summary: counts placed orders only', async () => {
  const [customer, product] = [await newCustomer(), await newProduct(99, 300)];
  const path = `/customers/${customer.id}/summary`;
  assert.deepEqual((await call('GET', path)).body, {
    customerId: customer.id,
    orderCount: 0,
    totalCents: 0,
  });
  const order = (quantity: number) =>
    create('/orders', { customerId: customer.id, items: [{ productId: product.id, quantity }] });
  await order(1);
  await order(2);
  await call('POST', `/orders/${(await order(5)).id}/cancel`);
  assert.deepEqual((await call('GET', path)).body, {
    customerId: customer.id,
    orderCount: 2,
    totalCents: 900,
  });
  assert.equal((await call('GET', '/customers/999999/summary')).status, 404);
});

test('totals beyond 32 bits are exact; beyond safe integers they are refused', async () => {
  const [customer, product] = [await newCustomer(), await newProduct(2147483647, 2147483647)];
  const order = (quantity: number) =>
    call('POST', '/orders', { customerId: customer.id, items: [{ productId: product.id, quantity }] });
  assert.equal((await order(1000)).body.totalCents, 2147483647000);
  assert.equal((await order(2147480000)).status, 400);
  assert.equal(await stockOf(product.id), 2147483647 - 1000);
  const summary = await call('GET', `/customers/${customer.id}/summary`);
  assert.equal(summary.body.totalCents, 2147483647000);
});

test('invalid input is a 400', async () => {
  const product = { name: 'Mug', priceCents: 1, stock: 1 };
  const customer = { name: 'Ada', email: 'ada@example.com' };
  const item = { productId: 1, quantity: 1 };
  const cases: [string, string, unknown?][] = [
    ['POST', '/products', '{"name":'],
    ['POST', '/products'],
    ['POST', '/products', []],
    ['POST', '/products', { ...product, name: ' ' }],
    ['POST', '/products', { ...product, name: 'a\0b' }],
    ['POST', '/products', { ...product, priceCents: -1 }],
    ['POST', '/products', { ...product, priceCents: 1.5 }],
    ['POST', '/products', { ...product, priceCents: '1' }],
    ['POST', '/products', { ...product, stock: 2147483648 }],
    ['POST', '/products', { ...product, stock: undefined }],
    ['GET', '/products/abc'],
    ['GET', '/products/%zz'],
    ['GET', '/products/99999999999'],
    ['POST', '/customers', { ...customer, email: 'nope' }],
    ['POST', '/customers', { ...customer, name: undefined }],
    ['GET', '/customers/x/summary'],
    ['POST', '/orders', { customerId: 1, items: [] }],
    ['POST', '/orders', { customerId: 1 }],
    ['POST', '/orders', { customerId: '1', items: [item] }],
    ['POST', '/orders', { customerId: 1, items: [{ ...item, quantity: 0 }] }],
    ['POST', '/orders', { customerId: 1, items: [{ ...item, quantity: 1.5 }] }],
    ['POST', '/orders', { customerId: 1, items: [null] }],
    ['GET', '/orders/0'],
    ['POST', '/orders/x/cancel'],
    ['GET', '/orders?limit=0'],
    ['GET', '/orders?limit=101'],
    ['GET', '/orders?limit=ten'],
    ['GET', '/orders?limit=1&limit=2'],
    ['GET', '/orders?status=shipped'],
    ['GET', '/orders?customerId=x'],
    ['GET', '/orders?cursor=garbage'],
    ['GET', '/orders?cursor='],
  ];
  for (const [method, path, body] of cases) {
    const res = await call(method, path, body);
    assert.equal(res.status, 400, `${method} ${path} ${JSON.stringify(body)} gave ${res.status}`);
  }
});

test('unknown routes are JSON 404s', async () => {
  assert.equal((await call('GET', '/nope')).status, 404);
});
