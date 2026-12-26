import assert from "node:assert/strict";
import { test } from "node:test";
import { assertError, startApi } from "./helpers.ts";

const api = await startApi();

test("places an order and takes the stock", async () => {
  const customer = await api.customer();
  const mug = await api.product({ name: "Mug", priceCents: 500, stock: 10 });
  const tea = await api.product({ name: "Tea", priceCents: 250, stock: 3 });
  const before = Date.now();
  // Not in product id order: items must come back in the order they were sent.
  const res = await api.post("/orders", {
    customerId: customer.id,
    items: [{ productId: tea.id, quantity: 3 }, { productId: mug.id, quantity: 2 }],
  });
  assert.equal(res.status, 201);
  const { id, createdAt } = res.body;
  assert.deepEqual(res.body, {
    id,
    status: "placed",
    createdAt,
    totalCents: 1750,
    customer,
    items: [
      { quantity: 3, unitPriceCents: 250, product: { id: tea.id, name: "Tea" } },
      { quantity: 2, unitPriceCents: 500, product: { id: mug.id, name: "Mug" } },
    ],
  });
  assert.equal(new Date(createdAt).toISOString(), createdAt);
  assert.ok(Math.abs(Date.parse(createdAt) - before) < 60_000);
  assert.deepEqual(await api.get(`/orders/${id}`), { status: 200, body: res.body });
  assert.deepEqual([await api.stock(mug.id), await api.stock(tea.id)], [8, 0]);
});

test("changes nothing when any product is short of stock", async () => {
  const customer = await api.customer();
  const plenty = await api.product({ stock: 10 });
  const scarce = await api.product({ stock: 1 });
  const items = [{ productId: plenty.id, quantity: 2 }, { productId: scarce.id, quantity: 2 }];
  assertError(await api.post("/orders", { customerId: customer.id, items }), 409);
  assert.deepEqual([await api.stock(plenty.id), await api.stock(scarce.id)], [10, 1]);
  assert.deepEqual((await api.get(`/orders?customerId=${customer.id}`)).body.orders, []);
});

test("adds up repeated products when checking stock", async () => {
  const customer = await api.customer();
  const product = await api.product({ stock: 5 });
  const order = (...quantities: number[]) =>
    api.post("/orders", {
      customerId: customer.id,
      items: quantities.map((quantity) => ({ productId: product.id, quantity })),
    });
  assertError(await order(3, 3), 409);
  assertError(await order(2 ** 31 - 1, 2 ** 31 - 1), 409);
  assert.equal((await order(3, 2)).status, 201);
  assert.equal(await api.stock(product.id), 0);
});

test("handles totals beyond 32 bits and refuses ones JSON cannot carry exactly", async () => {
  const customer = await api.customer();
  const max = 2 ** 31 - 1;
  const product = await api.product({ priceCents: max, stock: max });
  assert.equal((await api.order(customer.id, product.id, 1000)).totalCents, max * 1000);
  assert.equal((await api.get(`/customers/${customer.id}/summary`)).body.totalCents, max * 1000);
  const items = [{ productId: product.id, quantity: max - 1000 }];
  assertError(await api.post("/orders", { customerId: customer.id, items }), 400);
  assert.equal(await api.stock(product.id), max - 1000);
});

test("404 for an unknown customer, product or order", async () => {
  const customer = await api.customer();
  const product = await api.product();
  const item = { productId: product.id, quantity: 1 };
  const missing = { productId: 999999, quantity: 1 };
  assertError(await api.post("/orders", { customerId: 999999, items: [item] }), 404);
  assertError(await api.post("/orders", { customerId: customer.id, items: [item, missing] }), 404);
  assert.equal(await api.stock(product.id), 10);
  assertError(await api.get("/orders/999999"), 404);
  assertError(await api.post("/orders/999999/cancel"), 404);
});

test("rejects invalid orders", async () => {
  const items = [{ productId: 1, quantity: 1 }];
  for (const body of [
    {}, { items }, { customerId: 1 }, { customerId: "1", items }, { customerId: 1, items: [] },
    { customerId: 1, items: [{ productId: 1 }] },
    ...[0, -1, 1.5, "1"].map((quantity) => ({ customerId: 1, items: [{ productId: 1, quantity }] })),
  ]) {
    assertError(await api.post("/orders", body), 400);
  }
  assertError(await api.get("/orders/abc"), 400);
  assertError(await api.post("/orders/abc/cancel"), 400);
});

test("cancels once and restores the stock", async () => {
  const customer = await api.customer();
  const product = await api.product({ stock: 5 });
  const order = await api.order(customer.id, product.id, 4);
  const cancelled = { ...order, status: "cancelled" };
  assert.deepEqual(await api.post(`/orders/${order.id}/cancel`), { status: 200, body: cancelled });
  assert.equal(await api.stock(product.id), 5);
  assertError(await api.post(`/orders/${order.id}/cancel`), 409);
  assert.equal(await api.stock(product.id), 5);
  assert.deepEqual((await api.get(`/orders/${order.id}`)).body, cancelled);
});

test("summary counts placed orders only", async () => {
  const customer = await api.customer();
  const summary = async () => (await api.get(`/customers/${customer.id}/summary`)).body;
  assert.deepEqual(await summary(), { customerId: customer.id, orderCount: 0, totalCents: 0 });
  const product = await api.product({ priceCents: 300 });
  await api.order(customer.id, product.id, 1);
  await api.order(customer.id, product.id, 2);
  const cancelled = await api.order(customer.id, product.id, 3);
  await api.post(`/orders/${cancelled.id}/cancel`);
  assert.deepEqual(await summary(), { customerId: customer.id, orderCount: 2, totalCents: 900 });
});

test("concurrent orders never oversell", async () => {
  const customer = await api.customer();
  const product = await api.product({ stock: 10 });
  const body = { customerId: customer.id, items: [{ productId: product.id, quantity: 1 }] };
  const results = await Promise.all(Array.from({ length: 40 }, () => api.post("/orders", body)));
  const count = (status: number) => results.filter((r) => r.status === status).length;
  assert.deepEqual([count(201), count(409)], [10, 30]);
  assert.equal(await api.stock(product.id), 0);
});

test("concurrent orders for the same products in opposite order do not deadlock", async () => {
  const customer = await api.customer();
  const items = [
    { productId: (await api.product({ stock: 100 })).id, quantity: 1 },
    { productId: (await api.product({ stock: 100 })).id, quantity: 1 },
  ];
  const results = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      api.post("/orders", { customerId: customer.id, items: i % 2 ? items : items.toReversed() }),
    ),
  );
  assert.ok(results.every((r) => r.status === 201));
});

test("concurrent cancels restore the stock once", async () => {
  const customer = await api.customer();
  const product = await api.product({ stock: 5 });
  const order = await api.order(customer.id, product.id, 5);
  const results = await Promise.all(Array.from({ length: 10 }, () => api.post(`/orders/${order.id}/cancel`)));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 9);
  assert.equal(await api.stock(product.id), 5);
});
