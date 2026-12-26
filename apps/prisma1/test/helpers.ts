import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after } from 'node:test';
import { db } from '../prisma/db.ts';
import { app } from '../src/app.ts';

const server = app.listen(0);
await once(server, 'listening');
const { port } = server.address() as AddressInfo;

const productIds: number[] = [];
const customerIds: number[] = [];

// Remove only what this file created, so the database can hold other data.
after(async () => {
  server.close();
  const { Order, OrderItem, Customer, Product } = db.orm.public;
  await OrderItem.where((i) => i.order.some((o) => o.customerId.in(customerIds))).deleteAndCount();
  await Order.where((o) => o.customerId.in(customerIds)).deleteAndCount();
  await Customer.where((c) => c.id.in(customerIds)).deleteAndCount();
  await Product.where((p) => p.id.in(productIds)).deleteAndCount();
  await db.close();
});

export type Response = { status: number; body: any };

export async function request(method: string, path: string, body?: unknown): Promise<Response> {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { 'content-type': 'application/json' },
          body: typeof body === 'string' ? body : JSON.stringify(body),
        }),
  });
  return { status: res.status, body: await res.json() };
}

export const get = (path: string) => request('GET', path);
export const post = (path: string, body?: unknown) => request('POST', path, body);

export function assertError(res: Response, status: number) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.deepEqual(Object.keys(res.body), ['error']);
  assert.equal(typeof res.body.error, 'string');
}

export const uniqueEmail = () => `${randomUUID()}@example.com`;

export async function createProduct(fields: { priceCents?: number; stock?: number } = {}) {
  const res = await post('/products', { name: 'Mug', priceCents: 500, stock: 10, ...fields });
  assert.equal(res.status, 201);
  productIds.push(res.body.id);
  return res.body;
}

export async function createCustomer(email = uniqueEmail()) {
  const res = await post('/customers', { name: 'Ada', email });
  assert.equal(res.status, 201);
  customerIds.push(res.body.id);
  return res.body;
}

export async function createOrder(customerId: number, productId: number, quantity = 1) {
  const res = await post('/orders', { customerId, items: [{ productId, quantity }] });
  assert.equal(res.status, 201);
  return res.body;
}

export async function stockOf(productId: number): Promise<number> {
  return (await get(`/products/${productId}`)).body.stock;
}
