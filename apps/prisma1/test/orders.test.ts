import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertError,
  createCustomer,
  createOrder,
  createProduct,
  get,
  post,
  stockOf,
} from './helpers.ts';

const MISSING = Number.MAX_SAFE_INTEGER;

test('placing an order returns it and takes its quantities out of stock', async () => {
  const customer = await createCustomer();
  const mug = await createProduct({ priceCents: 500, stock: 10 });
  const pen = await createProduct({ priceCents: 120, stock: 5 });
  const res = await post('/orders', {
    customerId: customer.id,
    items: [
      { productId: pen.id, quantity: 5 },
      { productId: mug.id, quantity: 2 },
    ],
  });
  assert.equal(res.status, 201);
  const { id, createdAt } = res.body;
  assert.equal(new Date(createdAt).toISOString(), createdAt);
  assert.deepEqual(res.body, {
    id,
    status: 'placed',
    createdAt,
    totalCents: 1600,
    customer,
    items: [
      { quantity: 5, unitPriceCents: 120, product: { id: pen.id, name: 'Mug' } },
      { quantity: 2, unitPriceCents: 500, product: { id: mug.id, name: 'Mug' } },
    ],
  });
  assert.deepEqual(await get(`/orders/${id}`), { status: 200, body: res.body });
  assert.equal(await stockOf(mug.id), 8);
  assert.equal(await stockOf(pen.id), 0);
});

test('an order with too little stock changes nothing', async () => {
  const customer = await createCustomer();
  const plenty = await createProduct({ stock: 10 });
  const scarce = await createProduct({ stock: 3 });
  for (const items of [
    [
      { productId: plenty.id, quantity: 1 },
      { productId: scarce.id, quantity: 4 },
    ],
    // Two lines of one product count together.
    [
      { productId: scarce.id, quantity: 2 },
      { productId: scarce.id, quantity: 2 },
    ],
    [{ productId: scarce.id, quantity: 2 ** 40 }],
  ]) {
    assertError(await post('/orders', { customerId: customer.id, items }), 409);
  }
  assert.equal(await stockOf(plenty.id), 10);
  assert.equal(await stockOf(scarce.id), 3);
  assert.deepEqual((await get(`/orders?customerId=${customer.id}`)).body.orders, []);
});

test('orders for a missing customer or product are 404 and change nothing', async () => {
  const customer = await createCustomer();
  const product = await createProduct();
  const item = { productId: product.id, quantity: 1 };
  assertError(await post('/orders', { customerId: MISSING, items: [item] }), 404);
  assertError(
    await post('/orders', { customerId: customer.id, items: [item, { productId: MISSING, quantity: 1 }] }),
    404,
  );
  assert.equal(await stockOf(product.id), 10);
  assertError(await get(`/orders/${MISSING}`), 404);
  assertError(await post(`/orders/${MISSING}/cancel`), 404);
});

test('invalid orders are 400', async () => {
  const customer = await createCustomer();
  const { id: productId } = await createProduct();
  for (const body of [
    {},
    { customerId: customer.id },
    { customerId: customer.id, items: [] },
    { customerId: String(customer.id), items: [{ productId, quantity: 1 }] },
    { customerId: customer.id, items: [{ productId, quantity: 0 }] },
    { customerId: customer.id, items: [{ productId, quantity: 1.5 }] },
    { customerId: customer.id, items: [{ quantity: 1 }] },
  ]) {
    assertError(await post('/orders', body), 400);
  }
  assertError(await get('/orders/abc'), 400);
  assertError(await post('/orders/abc/cancel'), 400);
});

test('an order whose total cannot be represented exactly is 400', async () => {
  const customer = await createCustomer();
  const max = 2 ** 31 - 1;
  const product = await createProduct({ priceCents: max, stock: max });
  const items = [{ productId: product.id, quantity: max }];
  assertError(await post('/orders', { customerId: customer.id, items }), 400);
  assert.equal(await stockOf(product.id), max);
});

test('cancelling returns the stock, once', async () => {
  const customer = await createCustomer();
  const product = await createProduct({ stock: 10 });
  const order = await createOrder(customer.id, product.id, 4);
  assert.deepEqual(await post(`/orders/${order.id}/cancel`), {
    status: 200,
    body: { ...order, status: 'cancelled' },
  });
  assert.equal(await stockOf(product.id), 10);
  assertError(await post(`/orders/${order.id}/cancel`), 409);
  assert.equal(await stockOf(product.id), 10);
});

test('concurrent orders never oversell', async () => {
  const customer = await createCustomer();
  const a = await createProduct({ stock: 5 });
  const b = await createProduct({ stock: 100 });
  const results = await Promise.all(
    Array.from({ length: 30 }, (_, i) => {
      const items = [a, b].map(({ id }) => ({ productId: id, quantity: 1 }));
      // Opposite item orders would deadlock if rows were locked as listed.
      return post('/orders', { customerId: customer.id, items: i % 2 ? items : items.reverse() });
    }),
  );
  const count = (status: number) => results.filter((r) => r.status === status).length;
  assert.deepEqual([count(201), count(409)], [5, 25]);
  assert.equal(await stockOf(a.id), 0);
  assert.equal(await stockOf(b.id), 95);
});

test('concurrent cancels return the stock once', async () => {
  const customer = await createCustomer();
  const product = await createProduct({ stock: 10 });
  const order = await createOrder(customer.id, product.id, 4);
  const results = await Promise.all(
    Array.from({ length: 10 }, () => post(`/orders/${order.id}/cancel`)),
  );
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 9);
  assert.equal(await stockOf(product.id), 10);
});
