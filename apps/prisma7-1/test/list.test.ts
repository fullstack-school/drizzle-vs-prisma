import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { assertError, migrate, setup } from "./helpers.ts";

const api = await setup("list");
const ada = await api.customer();
const bob = await api.customer();
const product = await api.product({ stock: 1000 });
const ids: number[] = []; // Ada's orders, newest first
for (let i = 0; i < 25; i++) ids.unshift((await api.order(ada.id, [product.id, 1])).id);
await api.order(bob.id, [product.id, 1]);

const idsOf = (res: { body: any }) => res.body.orders.map((o: any) => o.id);

async function walk(query: string, betweenPages = async () => {}) {
  const pages: number[][] = [];
  let cursor: string | null = null;
  do {
    const res = await api.get(`/orders?${query}${cursor ? `&cursor=${cursor}` : ""}`);
    assert.equal(res.status, 200);
    pages.push(idsOf(res));
    cursor = res.body.nextCursor;
    await betweenPages();
  } while (cursor);
  return pages;
}

test("lists newest first, 20 by default", async () => {
  const res = await api.get(`/orders?customerId=${ada.id}`);
  assert.deepEqual(idsOf(res), ids.slice(0, 20));
  assert.equal(typeof res.body.nextCursor, "string");
  assert.deepEqual(res.body.orders[0], (await api.get(`/orders/${ids[0]}`)).body);
});

test("pages through every order; the last page has no cursor", async () => {
  const pages = await walk(`customerId=${ada.id}&limit=5`);
  assert.equal(pages.length, 5); // an exact multiple doesn't give an empty page
  assert.deepEqual(pages.flat(), ids);
});

test("orders created in the same millisecond are neither lost nor repeated", async () => {
  await api.db.order.updateMany({ where: { customerId: ada.id }, data: { createdAt: new Date() } });
  assert.deepEqual((await walk(`customerId=${ada.id}&limit=4`)).flat(), ids);
});

test("new orders don't shift later pages", async () => {
  const pages = await walk("limit=10", async () => {
    await api.order(bob.id, [product.id, 1]);
  });
  const seen = pages.flat();
  assert.equal(new Set(seen).size, seen.length);
  assert.deepEqual(seen.filter((id) => ids.includes(id)), ids);
});

test("filters by status and customer", async () => {
  await api.post(`/orders/${ids[3]}/cancel`);
  assert.deepEqual(idsOf(await api.get("/orders?status=cancelled")), [ids[3]]);
  assert.deepEqual(idsOf(await api.get(`/orders?status=cancelled&customerId=${bob.id}`)), []);
  const placed = await api.get(`/orders?status=placed&limit=100&customerId=${ada.id}`);
  assert.deepEqual(idsOf(placed), ids.filter((id) => id !== ids[3]));
  assert.deepEqual((await api.get("/orders?customerId=999999")).body, { orders: [], nextCursor: null });
});

test("migrate is repeatable and the server serves the migrated database", async () => {
  await migrate(api.url);
  const port = 20_000 + (process.pid % 20_000);
  const server = spawn(process.execPath, ["src/server.ts"], {
    env: { ...process.env, DATABASE_URL: api.url, PORT: String(port) },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    await once(server.stdout, "data");
    const health = await fetch(`http://localhost:${port}/health`);
    assert.equal(health.status, 200);
    const res = await fetch(`http://localhost:${port}/orders/${ids[0]}`);
    assert.equal(res.status, 200);
  } finally {
    server.kill("SIGTERM");
  }
  const [code] = await once(server, "exit");
  assert.equal(code, 0);
  assertError(await api.get("/orders/999999"), 404);
});
