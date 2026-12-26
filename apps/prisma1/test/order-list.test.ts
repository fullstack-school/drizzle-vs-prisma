import assert from 'node:assert/strict';
import { test } from 'node:test';
import { db } from '../prisma/db.ts';
import { assertError, createCustomer, createOrder, createProduct, get, post } from './helpers.ts';

const ids = (orders: { id: number }[]) => orders.map((o) => o.id);

test('orders are listed newest first, in pages, without gaps or repeats', async () => {
  const customer = await createCustomer();
  const product = await createProduct();
  const created = [];
  for (let i = 0; i < 5; i++) created.push(await createOrder(customer.id, product.id));
  // Give the middle three one timestamp, so that a page boundary falls inside a tie.
  const tied = ids(created.slice(1, 4));
  const createdAt = new Date(created[1].createdAt);
  await db.orm.public.Order.where((o) => o.id.in(tied)).updateAndCount({ createdAt });

  const seen: number[] = [];
  const sizes: number[] = [];
  let cursor: string | null = null;
  do {
    const query = `customerId=${customer.id}&limit=2${cursor ? `&cursor=${cursor}` : ''}`;
    const { status, body } = await get(`/orders?${query}`);
    assert.equal(status, 200);
    seen.push(...ids(body.orders));
    sizes.push(body.orders.length);
    cursor = body.nextCursor;
  } while (cursor);
  assert.deepEqual(seen, ids(created).reverse());
  assert.deepEqual(sizes, [2, 2, 1]);
});

test('nextCursor is null when the last page is full', async () => {
  const customer = await createCustomer();
  const product = await createProduct();
  const order = await createOrder(customer.id, product.id);
  assert.deepEqual((await get(`/orders?customerId=${customer.id}&limit=1`)).body, {
    orders: [order],
    nextCursor: null,
  });
});

test('orders are filtered by customer and status', async () => {
  const [customer, other] = [await createCustomer(), await createCustomer()];
  const product = await createProduct();
  const placed = await createOrder(customer.id, product.id);
  const cancelled = await createOrder(customer.id, product.id);
  await createOrder(other.id, product.id);
  await post(`/orders/${cancelled.id}/cancel`);

  const list = async (query: string) => ids((await get(`/orders?${query}`)).body.orders);
  assert.deepEqual(await list(`customerId=${customer.id}`), [cancelled.id, placed.id]);
  assert.deepEqual(await list(`customerId=${customer.id}&status=placed`), [placed.id]);
  assert.deepEqual(await list(`customerId=${customer.id}&status=cancelled`), [cancelled.id]);
  assert.deepEqual(await list(`customerId=${Number.MAX_SAFE_INTEGER}`), []);
  const { body } = await get('/orders?status=cancelled&limit=100');
  assert.ok(body.orders.length > 0);
  assert.ok(body.orders.every((o: { status: string }) => o.status === 'cancelled'));
});

test('without filters, a page has 20 orders by default', async () => {
  const customer = await createCustomer();
  const product = await createProduct({ stock: 21 });
  await Promise.all(Array.from({ length: 21 }, () => createOrder(customer.id, product.id)));
  const { body } = await get('/orders');
  assert.equal(body.orders.length, 20);
  assert.equal(typeof body.nextCursor, 'string');
  const times = body.orders.map((o: { createdAt: string }) => o.createdAt);
  assert.deepEqual(times, times.toSorted().reverse());
});

test('invalid list queries are 400', async () => {
  for (const query of [
    'limit=0',
    'limit=101',
    'limit=x',
    'limit=',
    'limit=1&limit=2',
    'status=shipped',
    'customerId=x',
    'cursor=',
    'cursor=nope',
    `cursor=${Buffer.from('1_99999999999999999').toString('base64url')}`,
  ]) {
    assertError(await get(`/orders?${query}`), 400);
  }
});
