import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expectError, get, newCustomer, post, request, uniqueEmail } from './helpers.ts';

test('health', async () => {
  assert.equal((await get('/health')).status, 200);
});

test('creates and reads a product', async () => {
  const input = { name: 'Mug', priceCents: 1250, stock: 3 };
  const { status, body } = await post('/products', input);
  assert.equal(status, 201);
  assert.deepEqual(body, { id: body.id, ...input });
  assert.deepEqual(await get(`/products/${body.id}`), { status: 200, body });
});

test('accepts a free product with no stock', async () => {
  assert.equal((await post('/products', { name: 'Flyer', priceCents: 0, stock: 0 })).status, 201);
});

test('rejects invalid products', async () => {
  const valid = { name: 'Mug', priceCents: 1, stock: 1 };
  const invalid = [
    undefined, [], '{not json', {},
    { ...valid, name: ' ' }, { ...valid, name: 5 }, { ...valid, name: 'a\0b' },
    { ...valid, priceCents: -1 }, { ...valid, priceCents: 1.5 }, { ...valid, priceCents: '1' },
    { ...valid, stock: -1 }, { ...valid, stock: null }, { ...valid, stock: 2 ** 31 },
  ];
  for (const body of invalid) await expectError(post('/products', body), 400);
});

test('unknown ids are 404 and malformed ids are 400', async () => {
  const huge = Number.MAX_SAFE_INTEGER;
  for (const path of [`/products/${huge}`, `/orders/${huge}`, `/customers/${huge}/summary`]) {
    await expectError(get(path), 404);
  }
  await expectError(post(`/orders/${huge}/cancel`), 404);
  for (const id of ['abc', '1.5', '-1', '0', '1e3', '%zz']) {
    await expectError(get(`/products/${id}`), 400);
    await expectError(get(`/orders/${id}`), 400);
  }
});

test('unknown routes are JSON 404s', async () => {
  await expectError(get('/nope'), 404);
  await expectError(request('DELETE', '/orders'), 404);
});

test('creates a customer and refuses a taken email', async () => {
  const input = { name: 'Ada', email: uniqueEmail() };
  const { status, body } = await post('/customers', input);
  assert.equal(status, 201);
  assert.deepEqual(body, { id: body.id, ...input });
  await expectError(post('/customers', { ...input, name: 'Bob' }), 409);
});

test('concurrent sign-ups with one email create one customer', async () => {
  const input = { name: 'Ada', email: uniqueEmail() };
  const results = await Promise.all(Array.from({ length: 8 }, () => post('/customers', input)));
  assert.deepEqual(results.map((r) => r.status).sort(), [201, ...Array(7).fill(409)]);
});

test('rejects invalid customers', async () => {
  for (const body of [{}, { name: 'Ada' }, { name: 'Ada', email: 'nope' }, { name: '', email: uniqueEmail() }]) {
    await expectError(post('/customers', body), 400);
  }
});

test('summary of a customer without orders is zero', async () => {
  const { id } = await newCustomer();
  assert.deepEqual((await get(`/customers/${id}/summary`)).body, {
    customerId: id, orderCount: 0, totalCents: 0,
  });
});
