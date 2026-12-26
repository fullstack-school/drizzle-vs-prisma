import assert from "node:assert/strict";
import { test } from "node:test";
import { assertError, startApi } from "./helpers.ts";

const api = await startApi();
const ada: any[] = []; // each newest first
const all: any[] = [];

const product = await api.product({ stock: 100 });
const [a, b] = [await api.customer(), await api.customer()];
const adaId: number = a.id;
// Placed in concurrent batches so that some share a createdAt.
for (let batch = 0; batch < 5; batch++) {
  all.push(...(await Promise.all([a, a, a, b, b].map((c) => api.order(c.id, product.id)))));
}
for (const order of all.slice(0, 7)) {
  Object.assign(order, (await api.post(`/orders/${order.id}/cancel`)).body);
}
all.sort((x, y) => Date.parse(y.createdAt) - Date.parse(x.createdAt) || y.id - x.id);
ada.push(...all.filter((o) => o.customer.id === adaId));

async function walk(query: string) {
  const pages: any[][] = [];
  let cursor: string | null = null;
  do {
    const res = await api.get(`/orders?${query}${cursor ? `&cursor=${cursor}` : ""}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    pages.push(res.body.orders);
    cursor = res.body.nextCursor;
  } while (cursor);
  return pages;
}

test("defaults to the 20 newest", async () => {
  const { body } = await api.get("/orders");
  assert.deepEqual(body.orders, all.slice(0, 20));
  assert.equal(typeof body.nextCursor, "string");
});

test("pages through everything without gaps or repeats", async () => {
  for (const limit of [1, 4, 100]) {
    assert.deepEqual((await walk(`limit=${limit}`)).flat(), all);
  }
});

test("has no next page when the last one is exactly full", async () => {
  assert.deepEqual((await walk("limit=5")).map((p) => p.length), [5, 5, 5, 5, 5]);
});

test("filters by customer and status, also across pages", async () => {
  assert.deepEqual((await walk(`customerId=${adaId}&limit=4`)).flat(), ada);
  for (const status of ["placed", "cancelled"]) {
    const matching = (orders: any[]) => orders.filter((o) => o.status === status);
    assert.deepEqual((await walk(`status=${status}&limit=3`)).flat(), matching(all));
    assert.deepEqual((await walk(`status=${status}&customerId=${adaId}&limit=2`)).flat(), matching(ada));
  }
  assert.deepEqual((await api.get("/orders?customerId=999999")).body, { orders: [], nextCursor: null });
});

test("a new order does not shift later pages", async () => {
  const first = (await api.get(`/orders?customerId=${adaId}&limit=5`)).body;
  const product = await api.product();
  await api.order(adaId, product.id);
  const second = (await api.get(`/orders?customerId=${adaId}&limit=5&cursor=${first.nextCursor}`)).body;
  assert.deepEqual([...first.orders, ...second.orders], ada.slice(0, 10));
});

test("rejects invalid queries", async () => {
  for (const query of [
    "limit=0", "limit=101", "limit=-1", "limit=1.5", "limit=x", "limit=", "limit=5&limit=6",
    "status=shipped", "status=", "customerId=x", "customerId=0", "cursor=", "cursor=garbage",
    `cursor=${Buffer.from("1_9999999999").toString("base64url")}`,
  ]) {
    assertError(await api.get(`/orders?${query}`), 400);
  }
});
