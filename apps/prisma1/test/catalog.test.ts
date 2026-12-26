import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertError,
  createCustomer,
  createOrder,
  createProduct,
  get,
  post,
  uniqueEmail,
} from './helpers.ts';

test('GET /health', async () => {
  assert.equal((await get('/health')).status, 200);
});

test('products are created and read back', async () => {
  const product = await createProduct({ priceCents: 1250, stock: 0 });
  assert.deepEqual(product, { id: product.id, name: 'Mug', priceCents: 1250, stock: 0 });
  assert.deepEqual(await get(`/products/${product.id}`), { status: 200, body: product });
});

test('unknown products and routes are 404', async () => {
  assertError(await get(`/products/${Number.MAX_SAFE_INTEGER}`), 404);
  assertError(await get('/nope'), 404);
});

test('invalid products are 400', async () => {
  const valid = { name: 'Mug', priceCents: 1, stock: 1 };
  for (const body of [
    undefined,
    '{"name":',
    [],
    { ...valid, name: ' ' },
    { ...valid, name: 'a\0b' },
    { ...valid, priceCents: -1 },
    { ...valid, priceCents: 1.5 },
    { ...valid, priceCents: '1' },
    { ...valid, priceCents: 2 ** 31 },
    { ...valid, stock: -1 },
    { name: 'Mug', priceCents: 1 },
  ]) {
    assertError(await post('/products', body), 400);
  }
  for (const id of ['abc', '0', '-1', '1.5', '%ff', '99999999999999999999']) {
    assertError(await get(`/products/${id}`), 400);
  }
});

test('customers are created with a unique email', async () => {
  const email = uniqueEmail();
  const customer = await createCustomer(email);
  assert.deepEqual(customer, { id: customer.id, name: 'Ada', email });
  assertError(await post('/customers', { name: 'Bob', email }), 409);
});

test('invalid customers are 400', async () => {
  for (const body of [{ name: 'Ada' }, { name: 'Ada', email: 'x' }, { name: '', email: uniqueEmail() }]) {
    assertError(await post('/customers', body), 400);
  }
});

test('the customer summary covers placed orders only', async () => {
  const customer = await createCustomer();
  const product = await createProduct({ priceCents: 300 });
  const summary = () => get(`/customers/${customer.id}/summary`);
  const expected = (orderCount: number, totalCents: number) => ({
    status: 200,
    body: { customerId: customer.id, orderCount, totalCents },
  });

  assert.deepEqual(await summary(), expected(0, 0));
  await createOrder(customer.id, product.id, 2);
  const second = await createOrder(customer.id, product.id, 3);
  assert.deepEqual(await summary(), expected(2, 1500));
  await post(`/orders/${second.id}/cancel`);
  assert.deepEqual(await summary(), expected(1, 600));

  assertError(await get(`/customers/${Number.MAX_SAFE_INTEGER}/summary`), 404);
  assertError(await get('/customers/abc/summary'), 400);
});
