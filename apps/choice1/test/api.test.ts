import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createApp } from "../src/app.ts";
import { createDb, type Db } from "../src/db.ts";
import { customers, orderItems, orders, products } from "../src/schema.ts";

// Everything happens in a throwaway schema, so whatever else is in the database is left alone.
const testSchema = `test_${process.pid}_${Date.now()}`;
let db: Db;
let server: Server;
let baseUrl: string;

/** Runs the real migrations, minus the "public" schema that drizzle-kit writes into them. */
async function migrateTestSchema() {
  const folder = await mkdtemp(join(tmpdir(), "migrations-"));
  try {
    await cp(join(import.meta.dirname, "../migrations"), folder, { recursive: true });
    for (const file of await readdir(folder)) {
      if (!file.endsWith(".sql")) continue;
      const path = join(folder, file);
      await writeFile(path, (await readFile(path, "utf8")).replaceAll('"public".', ""));
    }
    await migrate(db, { migrationsFolder: folder, migrationsSchema: testSchema });
  } finally {
    await rm(folder, { recursive: true });
  }
}

before(async () => {
  db = createDb({
    connectionString:
      process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/choice1",
    options: `-c search_path=${testSchema}`,
  });
  await db.execute(sql`create schema ${sql.identifier(testSchema)}`);
  await migrateTestSchema();
  server = createApp(db).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.close();
  await db.execute(sql`drop schema if exists ${sql.identifier(testSchema)} cascade`);
  await db.$client.end();
});

beforeEach(async () => {
  await db.delete(orderItems);
  await db.delete(orders);
  await db.delete(products);
  await db.delete(customers);
});

async function request(method: string, path: string, body?: unknown) {
  const res = await fetch(baseUrl + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const get = (path: string) => request("GET", path);
const post = (path: string, body?: unknown) => request("POST", path, body);

async function create(path: string, body: unknown) {
  const res = await post(path, body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
const createProduct = (stock = 10, priceCents = 250, name = "Mug") =>
  create("/products", { name, priceCents, stock });
const createCustomer = (email = "ada@example.com") => create("/customers", { name: "Ada", email });
const createOrder = (customerId: number, productId: number, quantity = 1) =>
  create("/orders", { customerId, items: [{ productId, quantity }] });
const stockOf = async (id: number) => (await get(`/products/${id}`)).body.stock;

function assertError(res: { status: number; body: any }, status: number) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.deepEqual(Object.keys(res.body), ["error"]);
  assert.equal(typeof res.body.error, "string");
}

test("health", async () => {
  assert.equal((await get("/health")).status, 200);
});

test("products can be created and read", async () => {
  const product = await createProduct(5, 0);
  assert.deepEqual(product, { id: product.id, name: "Mug", priceCents: 0, stock: 5 });
  assert.deepEqual(await get(`/products/${product.id}`), { status: 200, body: product });
  assertError(await get("/products/999999999999"), 404);
});

test("customer emails are unique, whatever their case", async () => {
  const customer = await createCustomer("Ada@example.com");
  assert.deepEqual(customer, { id: customer.id, name: "Ada", email: "Ada@example.com" });
  assertError(await post("/customers", { name: "B", email: "Ada@example.com" }), 409);
  assertError(await post("/customers", { name: "B", email: "ada@EXAMPLE.com" }), 409);
});

test("placing an order takes stock and returns the order", async () => {
  const customer = await createCustomer();
  const mug = await createProduct(10, 250, "Mug");
  const hat = await createProduct(3, 1000, "Hat");
  const order = await create("/orders", {
    customerId: customer.id,
    items: [
      { productId: hat.id, quantity: 3 },
      { productId: mug.id, quantity: 2 },
    ],
  });
  assert.deepEqual(order, {
    id: order.id,
    status: "placed",
    createdAt: new Date(order.createdAt).toISOString(),
    totalCents: 3500,
    customer,
    items: [
      { quantity: 3, unitPriceCents: 1000, product: { id: hat.id, name: "Hat" } },
      { quantity: 2, unitPriceCents: 250, product: { id: mug.id, name: "Mug" } },
    ],
  });
  assert.deepEqual(await get(`/orders/${order.id}`), { status: 200, body: order });
  assert.equal(await stockOf(mug.id), 8);
  assert.equal(await stockOf(hat.id), 0);
  assertError(await get("/orders/999999999"), 404);
});

test("orders keep the unit price of when they were placed", async () => {
  const customer = await createCustomer();
  const product = await createProduct(10, 250);
  const order = await createOrder(customer.id, product.id, 2);
  await db.update(products).set({ priceCents: 999 });
  assert.deepEqual((await get(`/orders/${order.id}`)).body, order);
  assert.equal((await get(`/customers/${customer.id}/summary`)).body.totalCents, 500);
});

test("a rejected order changes nothing", async () => {
  const customer = await createCustomer();
  const plenty = await createProduct(10);
  const scarce = await createProduct(1);
  const items = [
    { productId: plenty.id, quantity: 1 },
    { productId: scarce.id, quantity: 2 },
  ];
  assertError(await post("/orders", { customerId: customer.id, items }), 409);
  assertError(await post("/orders", { customerId: 999999999, items }), 404);
  items[1]!.productId = 999999999;
  assertError(await post("/orders", { customerId: customer.id, items }), 404);
  assert.equal(await stockOf(plenty.id), 10);
  assert.equal(await stockOf(scarce.id), 1);
  assert.deepEqual((await get("/orders")).body, { orders: [], nextCursor: null });
});

test("stock has to cover all lines for the same product", async () => {
  const customer = await createCustomer();
  const product = await createProduct(5);
  const order = (...quantities: number[]) =>
    post("/orders", {
      customerId: customer.id,
      items: quantities.map((quantity) => ({ productId: product.id, quantity })),
    });
  assertError(await order(3, 3), 409);
  const placed = await order(3, 2);
  assert.equal(placed.status, 201);
  assert.equal(await stockOf(product.id), 0);
  assert.equal((await post(`/orders/${placed.body.id}/cancel`)).status, 200);
  assert.equal(await stockOf(product.id), 5);
});

test("cancelling restores stock, once", async () => {
  const customer = await createCustomer();
  const product = await createProduct(10);
  const order = await createOrder(customer.id, product.id, 4);
  assert.deepEqual(await post(`/orders/${order.id}/cancel`), {
    status: 200,
    body: { ...order, status: "cancelled" },
  });
  assertError(await post(`/orders/${order.id}/cancel`), 409);
  assert.equal(await stockOf(product.id), 10);
  assertError(await post("/orders/999999999/cancel"), 404);
});

test("concurrent orders never oversell", async () => {
  const customer = await createCustomer();
  const a = await createProduct(5);
  const b = await createProduct(100);
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) => {
      const items = [a, b].map(({ id }) => ({ productId: id, quantity: 1 }));
      // Opposite orders would deadlock if locks were taken as listed.
      return post("/orders", { customerId: customer.id, items: i % 2 ? items : items.reverse() });
    }),
  );
  assert.equal(results.filter((r) => r.status === 201).length, 5);
  assert.equal(results.filter((r) => r.status === 409).length, 15);
  assert.equal(await stockOf(a.id), 0);
  assert.equal(await stockOf(b.id), 95);
});

test("concurrent cancels restore stock once", async () => {
  const customer = await createCustomer();
  const product = await createProduct(10);
  const order = await createOrder(customer.id, product.id, 4);
  const results = await Promise.all(
    Array.from({ length: 8 }, () => post(`/orders/${order.id}/cancel`)),
  );
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.equal(results.filter((r) => r.status === 409).length, 7);
  assert.equal(await stockOf(product.id), 10);
});

test("orders are listed newest first, page by page", async () => {
  const customer = await createCustomer();
  const product = await createProduct(100);
  const placed = [];
  for (let i = 0; i < 25; i++) placed.push(await createOrder(customer.id, product.id));
  // Orders sharing a timestamp must be neither skipped nor repeated.
  await db.update(orders).set({ createdAt: new Date() });
  const newestFirst = placed.map((o) => o.id).reverse();

  const first = (await get("/orders")).body;
  assert.equal(first.orders.length, 20);
  assert.equal((await get("/orders?limit=25")).body.nextCursor, null);

  const seen: number[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const { status, body } = await get(`/orders?limit=10${cursor ? `&cursor=${cursor}` : ""}`);
    assert.equal(status, 200);
    seen.push(...body.orders.map((o: any) => o.id));
    cursor = body.nextCursor;
    pages++;
  } while (cursor);
  assert.equal(pages, 3);
  assert.deepEqual(seen, newestFirst);
});

test("creation time, not id, decides what is newest", async () => {
  const customer = await createCustomer();
  const product = await createProduct();
  const lowerId = await createOrder(customer.id, product.id);
  await db.update(orders).set({ createdAt: new Date(Date.now() + 60_000) });
  const higherId = await createOrder(customer.id, product.id);
  const first = (await get("/orders?limit=1")).body;
  assert.equal(first.orders[0].id, lowerId.id);
  const second = (await get(`/orders?limit=1&cursor=${first.nextCursor}`)).body;
  assert.equal(second.orders[0].id, higherId.id);
  assert.equal(second.nextCursor, null);
});

test("orders can be filtered by customer and status", async () => {
  const ada = await createCustomer();
  const bob = await createCustomer("bob@example.com");
  const product = await createProduct();
  const ada1 = await createOrder(ada.id, product.id);
  const ada2 = await createOrder(ada.id, product.id);
  const bob1 = await createOrder(bob.id, product.id);
  await post(`/orders/${ada1.id}/cancel`);
  const ids = async (query: string) =>
    (await get(`/orders?${query}`)).body.orders.map((o: any) => o.id);
  assert.deepEqual(await ids(`customerId=${ada.id}`), [ada2.id, ada1.id]);
  assert.deepEqual(await ids("status=placed"), [bob1.id, ada2.id]);
  assert.deepEqual(await ids(`customerId=${ada.id}&status=cancelled`), [ada1.id]);
  assert.deepEqual(await ids("customerId=999999999"), []);
});

test("summary covers placed orders only", async () => {
  const customer = await createCustomer();
  const path = `/customers/${customer.id}/summary`;
  const summary = { customerId: customer.id, orderCount: 0, totalCents: 0 };
  assert.deepEqual((await get(path)).body, summary);

  const a = await createProduct(10, 250);
  const b = await createProduct(10, 2_000_000_000);
  const items = [a, b].map(({ id }) => ({ productId: id, quantity: 2 }));
  await create("/orders", { customerId: customer.id, items });
  await createOrder(customer.id, a.id);
  const cancelled = await createOrder(customer.id, a.id);
  await post(`/orders/${cancelled.id}/cancel`);
  assert.deepEqual((await get(path)).body, {
    customerId: customer.id,
    orderCount: 2,
    totalCents: 4_000_000_750,
  });
  assertError(await get("/customers/999999999/summary"), 404);
});

test("invalid input is a 400", async () => {
  const item = { productId: 1, quantity: 1 };
  const badBodies: [string, unknown][] = [
    ["/products", undefined],
    ["/products", "{not json"],
    ["/products", []],
    ["/products", { priceCents: 1, stock: 1 }],
    ["/products", { name: " ", priceCents: 1, stock: 1 }],
    ["/products", { name: "a\0b", priceCents: 1, stock: 1 }],
    ["/products", { name: "a", priceCents: -1, stock: 1 }],
    ["/products", { name: "a", priceCents: 1.5, stock: 1 }],
    ["/products", { name: "a", priceCents: "1", stock: 1 }],
    ["/products", { name: "a", priceCents: 1, stock: 3_000_000_000 }],
    ["/customers", { name: "a" }],
    ["/customers", { name: "a", email: "nope" }],
    ["/orders", { items: [item] }],
    ["/orders", { customerId: 1 }],
    ["/orders", { customerId: 1, items: [] }],
    ["/orders", { customerId: 1, items: [{ ...item, quantity: 0 }] }],
    ["/orders", { customerId: 1, items: [{ ...item, productId: "1" }] }],
    ["/orders/abc/cancel", undefined],
  ];
  for (const [path, body] of badBodies) assertError(await post(path, body), 400);

  const cursor = (text: string) => Buffer.from(text).toString("base64url");
  const badPaths = [
    "/products/abc",
    "/products/0",
    "/products/%E0",
    "/orders/1.5",
    "/customers/-1/summary",
    "/orders?limit=0",
    "/orders?limit=101",
    "/orders?limit=",
    "/orders?limit=1e1",
    "/orders?limit=1&limit=2",
    "/orders?customerId=x",
    "/orders?status=shipped",
    "/orders?cursor=",
    "/orders?cursor=garbage",
    `/orders?cursor=${cursor("1.9999999999999999")}`,
  ];
  for (const path of badPaths) assertError(await get(path), 400);
});

test("unknown routes are a JSON 404", async () => {
  assertError(await get("/nope"), 404);
});
