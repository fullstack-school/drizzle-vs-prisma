import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectError, get, newCustomer, newOrder, newProduct, post, stockOf } from './helpers.ts';

test('places an order, takes stock and reads it back', async () => {
  const customer = await newCustomer();
  const mug = await newProduct(10, 250);
  const pen = await newProduct(5, 99);
  const order = await newOrder(customer.id, [pen.id, 1], [mug.id, 3]);

  assert.deepEqual(order, {
    id: order.id,
    status: 'placed',
    createdAt: new Date(order.createdAt).toISOString(),
    totalCents: 849,
    customer,
    items: [
      { quantity: 1, unitPriceCents: 99, product: { id: pen.id, name: pen.name } },
      { quantity: 3, unitPriceCents: 250, product: { id: mug.id, name: mug.name } },
    ],
  });
  assert.deepEqual(await get(`/orders/${order.id}`), { status: 200, body: order });
  assert.equal(await stockOf(mug.id), 7);
  assert.equal(await stockOf(pen.id), 4);
});

test('too little stock changes nothing', async () => {
  const { id: customerId } = await newCustomer();
  const plenty = await newProduct(10);
  const scarce = await newProduct(1);
  const items = [{ productId: plenty.id, quantity: 2 }, { productId: scarce.id, quantity: 2 }];
  await expectError(post('/orders', { customerId, items }), 409);
  assert.equal(await stockOf(plenty.id), 10);
  assert.equal(await stockOf(scarce.id), 1);
  assert.deepEqual((await get(`/orders?customerId=${customerId}`)).body.orders, []);
});

test('repeated products count together against stock', async () => {
  const { id: customerId } = await newCustomer();
  const { id: productId } = await newProduct(5);
  const item = { productId, quantity: 3 };
  await expectError(post('/orders', { customerId, items: [item, item] }), 409);
  const order = await newOrder(customerId, [productId, 3], [productId, 2]);
  assert.equal(order.items.length, 2);
  assert.equal(await stockOf(productId), 0);
  await post(`/orders/${order.id}/cancel`);
  assert.equal(await stockOf(productId), 5);
});

test('unknown customer or product is 404 and changes nothing', async () => {
  const { id: customerId } = await newCustomer();
  const { id: productId } = await newProduct(5);
  const missing = Number.MAX_SAFE_INTEGER;
  const item = { productId, quantity: 1 };
  await expectError(post('/orders', { customerId: missing, items: [item] }), 404);
  await expectError(post('/orders', { customerId, items: [item, { productId: missing, quantity: 1 }] }), 404);
  assert.equal(await stockOf(productId), 5);
});

test('rejects invalid orders', async () => {
  const { id: customerId } = await newCustomer();
  const { id: productId } = await newProduct();
  const invalid = [
    {}, { customerId }, { customerId, items: [] }, { customerId, items: {} },
    { customerId: String(customerId), items: [{ productId, quantity: 1 }] },
    ...[0, -1, 1.5, '1', null].map((quantity) => ({ customerId, items: [{ productId, quantity }] })),
  ];
  for (const body of invalid) await expectError(post('/orders', body), 400);
});

test('totals beyond 32 bits work; totals beyond a safe integer are refused', async () => {
  const { id: customerId } = await newCustomer();
  const max = 2 ** 31 - 1;
  const { id: productId } = await newProduct(max, max);
  assert.equal((await newOrder(customerId, [productId, 1000])).totalCents, max * 1000);
  await expectError(post('/orders', { customerId, items: [{ productId, quantity: max - 1000 }] }), 400);
  assert.equal(await stockOf(productId), max - 1000);
});

test('concurrent orders never oversell', async () => {
  const { id: customerId } = await newCustomer();
  const { id: productId } = await newProduct(5);
  const body = { customerId, items: [{ productId, quantity: 1 }] };
  const results = await Promise.all(Array.from({ length: 20 }, () => post('/orders', body)));
  assert.equal(results.filter((r) => r.status === 201).length, 5);
  assert.equal(results.filter((r) => r.status === 409).length, 15);
  assert.equal(await stockOf(productId), 0);
});

test('concurrent orders and cancellations of the same products do not deadlock', async () => {
  const { id: customerId } = await newCustomer();
  const a = await newProduct(100);
  const b = await newProduct(100);
  await Promise.all(
    Array.from({ length: 20 }, async (_, i) => {
      const [first, second] = i % 2 ? [a, b] : [b, a];
      const order = await newOrder(customerId, [first.id, 1], [second.id, 1]);
      assert.equal((await post(`/orders/${order.id}/cancel`)).status, 200);
    }),
  );
  assert.equal(await stockOf(a.id), 100);
  assert.equal(await stockOf(b.id), 100);
});

test('cancels once and restores stock', async () => {
  const { id: customerId } = await newCustomer();
  const { id: productId } = await newProduct(5);
  const order = await newOrder(customerId, [productId, 4]);
  assert.deepEqual(await post(`/orders/${order.id}/cancel`), {
    status: 200,
    body: { ...order, status: 'cancelled' },
  });
  assert.equal(await stockOf(productId), 5);
  await expectError(post(`/orders/${order.id}/cancel`), 409);
  assert.equal(await stockOf(productId), 5);
});

test('concurrent cancellations restore stock once', async () => {
  const { id: customerId } = await newCustomer();
  const { id: productId } = await newProduct(5);
  const { id } = await newOrder(customerId, [productId, 4]);
  const results = await Promise.all(Array.from({ length: 8 }, () => post(`/orders/${id}/cancel`)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, ...Array(7).fill(409)]);
  assert.equal(await stockOf(productId), 5);
});

test('summary counts placed orders only', async () => {
  const { id: customerId } = await newCustomer();
  const { id: productId } = await newProduct(10, 100);
  await newOrder(customerId, [productId, 1]);
  await newOrder(customerId, [productId, 2]);
  const { id } = await newOrder(customerId, [productId, 3]);
  await post(`/orders/${id}/cancel`);
  assert.deepEqual((await get(`/customers/${customerId}/summary`)).body, {
    customerId, orderCount: 2, totalCents: 300,
  });
});

test('pages through orders newest first, with filters', async () => {
  const { id: customerId } = await newCustomer();
  const { id: productId } = await newProduct(100);
  // Placed at once, so some share a createdAt and the id has to break ties.
  const orders = await Promise.all(
    Array.from({ length: 25 }, () => newOrder(customerId, [productId, 1])),
  );
  orders.sort((x, y) => y.createdAt.localeCompare(x.createdAt) || y.id - x.id);

  const pages = async (query: string) => {
    const sizes: number[] = [];
    const seen: any[] = [];
    let cursor: string | null = null;
    do {
      const { status, body } = await get(`/orders?${query}${cursor ? `&cursor=${cursor}` : ''}`);
      assert.equal(status, 200);
      assert.deepEqual(Object.keys(body), ['orders', 'nextCursor']);
      sizes.push(body.orders.length);
      seen.push(...body.orders);
      cursor = body.nextCursor;
    } while (cursor);
    return { sizes, seen };
  };

  assert.deepEqual(await pages(`customerId=${customerId}`), { sizes: [20, 5], seen: orders });
  // An exactly full last page still ends the list.
  assert.deepEqual(await pages(`customerId=${customerId}&limit=5`), { sizes: [5, 5, 5, 5, 5], seen: orders });

  for (const i of [3, 7]) {
    orders[i] = (await post(`/orders/${orders[i].id}/cancel`)).body;
  }
  const withStatus = (status: string) => orders.filter((order) => order.status === status);
  assert.deepEqual(
    (await pages(`customerId=${customerId}&status=cancelled&limit=1`)).seen,
    withStatus('cancelled'),
  );
  assert.deepEqual((await pages(`customerId=${customerId}&status=placed&limit=10`)).seen, withStatus('placed'));
});

test('lists across customers without filters', async () => {
  const { id: productId } = await newProduct();
  const first = await newOrder((await newCustomer()).id, [productId, 1]);
  const second = await newOrder((await newCustomer()).id, [productId, 1]);
  const { body } = await get('/orders?limit=100');
  const ids = body.orders.map((order: any) => order.id);
  assert.ok(ids.includes(first.id) && ids.indexOf(second.id) < ids.indexOf(first.id));
});

test('rejects invalid list queries', async () => {
  const forged = Buffer.from('x.1').toString('base64url');
  for (const query of [
    'limit=0', 'limit=101', 'limit=abc', 'limit=1.5', 'status=shipped', 'status=placed&status=placed',
    'customerId=abc', 'cursor=nonsense', 'cursor=', `cursor=${forged}`,
  ]) {
    await expectError(get(`/orders?${query}`), 400);
  }
});
