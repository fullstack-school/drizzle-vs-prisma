import assert from "node:assert/strict";
import { test } from "node:test";
import { assertError, setup } from "./helpers.ts";

const api = await setup("orders");

test("places an order, takes the stock and reads it back", async () => {
  const customer = await api.customer();
  const mug = await api.product({ name: "Mug", priceCents: 500, stock: 10 });
  const pen = await api.product({ name: "Pen", priceCents: 150, stock: 4 });
  const order = await api.order(customer.id, [pen.id, 4], [mug.id, 2]);

  assert.equal(new Date(order.createdAt).toISOString(), order.createdAt);
  assert.deepEqual(order, {
    id: order.id,
    status: "placed",
    createdAt: order.createdAt,
    totalCents: 1600,
    customer,
    items: [
      { quantity: 4, unitPriceCents: 150, product: { id: pen.id, name: "Pen" } },
      { quantity: 2, unitPriceCents: 500, product: { id: mug.id, name: "Mug" } },
    ],
  });
  assert.equal(await api.stock(mug.id), 8);
  assert.equal(await api.stock(pen.id), 0);
  assert.deepEqual(await api.get(`/orders/${order.id}`), { status: 200, body: order });
  assertError(await api.get("/orders/999999"), 404);
});

test("keeps the unit price from the time of the order", async () => {
  const customer = await api.customer();
  const product = await api.product({ priceCents: 500 });
  const order = await api.order(customer.id, [product.id, 2]);
  await api.db.product.update({ where: { id: product.id }, data: { priceCents: 900 } });
  assert.deepEqual((await api.get(`/orders/${order.id}`)).body, order);
});

test("too little stock is a 409 and changes nothing", async () => {
  const customer = await api.customer();
  const plenty = await api.product({ stock: 10 });
  const scarce = await api.product({ stock: 1 });
  const items = [
    { productId: plenty.id, quantity: 2 },
    { productId: scarce.id, quantity: 2 },
  ];
  assertError(await api.post("/orders", { customerId: customer.id, items }), 409);
  assert.equal(await api.stock(plenty.id), 10);
  assert.equal(await api.stock(scarce.id), 1);
  assert.deepEqual((await api.get(`/orders?customerId=${customer.id}`)).body.orders, []);
});

test("lines for the same product count together against its stock", async () => {
  const customer = await api.customer();
  const product = await api.product({ priceCents: 10, stock: 5 });
  const line = { productId: product.id, quantity: 3 };
  assertError(await api.post("/orders", { customerId: customer.id, items: [line, line] }), 409);
  const order = await api.order(customer.id, [product.id, 3], [product.id, 2]);
  assert.equal(order.totalCents, 50);
  assert.equal(await api.stock(product.id), 0);
  await api.post(`/orders/${order.id}/cancel`);
  assert.equal(await api.stock(product.id), 5);
});

test("an unknown customer or product is a 404 and changes nothing", async () => {
  const customer = await api.customer();
  const product = await api.product();
  const item = { productId: product.id, quantity: 1 };
  assertError(await api.post("/orders", { customerId: 999999, items: [item] }), 404);
  const items = [item, { productId: 999999, quantity: 1 }];
  assertError(await api.post("/orders", { customerId: customer.id, items }), 404);
  assert.equal(await api.stock(product.id), 10);
});

test("totals can exceed 32 bits", async () => {
  const customer = await api.customer();
  const product = await api.product({ priceCents: 2_000_000_000, stock: 10 });
  const order = await api.order(customer.id, [product.id, 5]);
  assert.equal(order.totalCents, 10_000_000_000);
  const summary = await api.get(`/customers/${customer.id}/summary`);
  assert.equal(summary.body.totalCents, 10_000_000_000);
});

test("simultaneous orders never oversell", async () => {
  const customer = await api.customer();
  const a = await api.product({ stock: 10 });
  const b = await api.product({ stock: 100 });
  // Half list the products in the opposite order, which would invite deadlocks.
  const results = await Promise.all(
    Array.from({ length: 40 }, (_, i) => {
      const items = [
        { productId: a.id, quantity: 1 },
        { productId: b.id, quantity: 1 },
      ];
      return api.post("/orders", {
        customerId: customer.id,
        items: i % 2 ? items : items.reverse(),
      });
    }),
  );
  assert.equal(results.filter((r) => r.status === 201).length, 10);
  assert.equal(results.filter((r) => r.status === 409).length, 30);
  assert.equal(await api.stock(a.id), 0);
  assert.equal(await api.stock(b.id), 90);
});

test("cancelling returns the stock, once", async () => {
  const customer = await api.customer();
  const product = await api.product({ stock: 10 });
  const order = await api.order(customer.id, [product.id, 4]);
  const results = await Promise.all(
    Array.from({ length: 5 }, () => api.post(`/orders/${order.id}/cancel`)),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409, 409]);
  const cancelled = { ...order, status: "cancelled" };
  assert.deepEqual(results.find((r) => r.status === 200)?.body, cancelled);
  assert.deepEqual((await api.get(`/orders/${order.id}`)).body, cancelled);
  assert.equal(await api.stock(product.id), 10);
  assertError(await api.post(`/orders/${order.id}/cancel`), 409);
  assertError(await api.post("/orders/999999/cancel"), 404);
});

test("summarises placed orders only", async () => {
  const customer = await api.customer();
  const product = await api.product({ priceCents: 100 });
  const path = `/customers/${customer.id}/summary`;
  const summary = (orderCount: number, totalCents: number) => ({
    status: 200,
    body: { customerId: customer.id, orderCount, totalCents },
  });
  assert.deepEqual(await api.get(path), summary(0, 0));
  await api.order(customer.id, [product.id, 1]);
  await api.order(customer.id, [product.id, 2]);
  const { id } = await api.order(customer.id, [product.id, 3]);
  await api.post(`/orders/${id}/cancel`);
  assert.deepEqual(await api.get(path), summary(2, 300));
  assertError(await api.get("/customers/999999/summary"), 404);
});
