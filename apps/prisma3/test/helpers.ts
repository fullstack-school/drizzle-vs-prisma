import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after } from 'node:test';
import { app } from '../src/app.ts';
import { db } from '../src/prisma/db.ts';

// Tests share a database that may already hold data, so each one creates its
// own customers and products and never deletes anything.

const server = app.listen(0);
await once(server, 'listening');
const base = `http://localhost:${(server.address() as AddressInfo).port}`;

after(async () => {
  server.close();
  await db.close();
});

export async function request(method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { 'content-type': 'application/json' },
          body: typeof body === 'string' ? body : JSON.stringify(body),
        }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

export const get = (path: string) => request('GET', path);
export const post = (path: string, body?: unknown) => request('POST', path, body);

export async function expectError(response: ReturnType<typeof request>, status: number) {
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

export const uniqueEmail = () => `${randomUUID()}@example.com`;
export const newCustomer = () => created('/customers', { name: 'Ada', email: uniqueEmail() });
export const newProduct = (stock = 10, priceCents = 250) =>
  created('/products', { name: 'Mug', priceCents, stock });
export const newOrder = (customerId: number, ...items: [productId: number, quantity: number][]) =>
  created('/orders', {
    customerId,
    items: items.map(([productId, quantity]) => ({ productId, quantity })),
  });
export const stockOf = async (productId: number) =>
  (await get(`/products/${productId}`)).body.stock;
