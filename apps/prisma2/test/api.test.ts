import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { createApp } from "../src/app.ts";
import { createDb, type Db } from "../src/db.ts";

// The tests only add rows, under fresh customers and products, and never delete anything.
const url =
  process.env["DATABASE_URL"] ?? "postgres://postgres:postgres@localhost:5433/prisma2";

let db: Db;
let server: Server;
let base: string;

before(async () => {
  execFileSync("npm", ["run", "migrate"], { env: { ...process.env, DATABASE_URL: url } });
  db = createDb(url);
  server = createApp(db).listen(0);
  await once(server, "listening");
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  server?.close();
  await db?.close();
});

type Reply = { status: number; body: any };

async function send(method: string, path: string, body?: unknown): Promise<Reply> {
  const res = await fetch(base + path, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: typeof body === "string" ? body : JSON.stringify(body),
        }),
  });
  return { status: res.status, body: await res.json() };
}
const get = (path: string) => send("GET", path);
const post = (path: string, body?: unknown) => send("POST", path, body);

function assertError(reply: Reply, status: number) {
  assert.equal(reply.status, status, JSON.stringify(reply.body));
  assert.deepEqual(Object.keys(reply.body), ["error"]);
  assert.equal(typeof reply.body.error, "string");
}

const uniqueEmail = () => `${randomUUID()}@example.com`;

async function created(path: string, body: unknown) {
  const reply = await post(path, body);
  assert.equal(reply.status, 201, JSON.stringify(reply.body));
  return reply.body;
}
const newProduct = (stock = 10, priceCents = 250) =>
  created("/products", { name: "Mug", priceCents, stock });
const newCustomer = () => created("/customers", { name: "Ada", email: uniqueEmail() });
const newOrder = (customerId: number, productId: number, quantity = 1) =>
  created("/orders", { customerId, items: [{ productId, quantity }] });
const stockOf = async (id: number) => (await get(`/products/${id}`)).body.stock;

const MISSING = Number.MAX_SAFE_INTEGER;

test("GET /health", async () => {
  assert.equal((await get("/health")).status, 200);
});

describe("products", () => {
  test("are created and read back", async () => {
    const product = await created("/products", { name: "Mug", priceCents: 1250, stock: 3 });
    assert.deepEqual(product, { id: product.id, name: "Mug", priceCents: 1250, stock: 3 });
    assert.deepEqual(await get(`/products/${product.id}`), { status: 200, body: product });
  });

  test("404 when missing, 400 when the id is malformed", async () => {
    assertError(await get(`/products/${MISSING}`), 404);
    for (const id of ["abc", "1.5", "-1", "99999999999999999999"]) {
      assertError(await get(`/products/${id}`), 400);
    }
  });

  test("reject invalid input", async () => {
    const valid = { name: "Mug", priceCents: 100, stock: 1 };
    for (const bad of [
      { ...valid, name: "" },
      { ...valid, name: "  " },
      { ...valid, name: "a\0b" },
      { ...valid, priceCents: -1 },
      { ...valid, priceCents: 1.5 },
      { ...valid, priceCents: "100" },
      { ...valid, priceCents: 2 ** 31 },
      { ...valid, stock: -1 },
      { name: "Mug" },
      [],
      '{"name":',
      undefined,
    ]) {
      assertError(await post("/products", bad), 400);
    }
  });
});

describe("customers", () => {
  test("are created, and a taken email is a 409", async () => {
    const email = uniqueEmail();
    const customer = await created("/customers", { name: "Ada", email });
    assert.deepEqual(customer, { id: customer.id, name: "Ada", email });
    assertError(await post("/customers", { name: "Bob", email }), 409);
  });

  test("reject invalid input", async () => {
    assertError(await post("/customers", { name: "Ada", email: "nope" }), 400);
    assertError(await post("/customers", { email: uniqueEmail() }), 400);
    assertError(
      await post("/customers", { name: "Ada", email: `a@${"b.".repeat(2000)}com` }),
      400,
    );
  });

  test("summary counts placed orders only", async () => {
    const customer = await newCustomer();
    const summary = `/customers/${customer.id}/summary`;
    const empty = { customerId: customer.id, orderCount: 0, totalCents: 0 };
    assert.deepEqual(await get(summary), { status: 200, body: empty });

    const product = await newProduct(10, 250);
    await newOrder(customer.id, product.id, 1);
    await newOrder(customer.id, product.id, 2);
    const cancelled = await newOrder(customer.id, product.id, 4);
    await post(`/orders/${cancelled.id}/cancel`);
    assert.deepEqual((await get(summary)).body, { ...empty, orderCount: 2, totalCents: 750 });

    assertError(await get(`/customers/${MISSING}/summary`), 404);
    assertError(await get("/customers/abc/summary"), 400);
  });
});

describe("placing orders", () => {
  test("returns the order and takes stock", async () => {
    const customer = await newCustomer();
    const [a, b] = [await newProduct(10, 250), await newProduct(5, 1000)];
    const order = await created("/orders", {
      customerId: customer.id,
      items: [
        { productId: b.id, quantity: 1 },
        { productId: a.id, quantity: 3 },
      ],
    });
    assert.deepEqual(order, {
      id: order.id,
      status: "placed",
      createdAt: new Date(order.createdAt).toISOString(),
      totalCents: 1750,
      customer,
      items: [
        { quantity: 1, unitPriceCents: 1000, product: { id: b.id, name: "Mug" } },
        { quantity: 3, unitPriceCents: 250, product: { id: a.id, name: "Mug" } },
      ],
    });
    assert.deepEqual(await get(`/orders/${order.id}`), { status: 200, body: order });
    assert.equal(await stockOf(a.id), 7);
    assert.equal(await stockOf(b.id), 4);
  });

  test("keeps the unit price from the time of the order", async () => {
    const [customer, product] = [await newCustomer(), await newProduct(5, 250)];
    const order = await newOrder(customer.id, product.id, 2);
    await db.orm.public.Product.where({ id: product.id }).updateFirst({ priceCents: 999 });
    assert.deepEqual((await get(`/orders/${order.id}`)).body, order);
  });

  test("changes nothing when any product has too little stock", async () => {
    const customer = await newCustomer();
    const [plenty, scarce] = [await newProduct(10), await newProduct(1)];
    const reply = await post("/orders", {
      customerId: customer.id,
      items: [
        { productId: plenty.id, quantity: 2 },
        { productId: scarce.id, quantity: 2 },
      ],
    });
    assertError(reply, 409);
    assert.equal(await stockOf(plenty.id), 10);
    assert.equal(await stockOf(scarce.id), 1);
    assert.deepEqual((await get(`/orders?customerId=${customer.id}`)).body.orders, []);
  });

  test("adds up a product that is listed twice", async () => {
    const [customer, product] = [await newCustomer(), await newProduct(5)];
    const twice = (quantity: number) => ({
      customerId: customer.id,
      items: [
        { productId: product.id, quantity },
        { productId: product.id, quantity },
      ],
    });
    assertError(await post("/orders", twice(3)), 409);
    const order = await created("/orders", twice(2));
    assert.equal(await stockOf(product.id), 1);
    await post(`/orders/${order.id}/cancel`);
    assert.equal(await stockOf(product.id), 5);
  });

  test("404 when the customer or a product is missing", async () => {
    const [customer, product] = [await newCustomer(), await newProduct(5)];
    const items = [{ productId: product.id, quantity: 1 }];
    assertError(await post("/orders", { customerId: MISSING, items }), 404);
    items.push({ productId: MISSING, quantity: 1 });
    assertError(await post("/orders", { customerId: customer.id, items }), 404);
    assert.equal(await stockOf(product.id), 5);
  });

  test("reject invalid input", async () => {
    const [customerId, productId] = [(await newCustomer()).id, (await newProduct()).id];
    for (const bad of [
      {},
      { customerId },
      { customerId, items: [] },
      { customerId, items: [{ productId, quantity: 0 }] },
      { customerId, items: [{ productId, quantity: 1.5 }] },
      { customerId, items: [{ quantity: 1 }] },
      { customerId: "1", items: [{ productId, quantity: 1 }] },
    ]) {
      assertError(await post("/orders", bad), 400);
    }
  });

  test("never oversells under concurrent orders", async () => {
    const customer = await newCustomer();
    const [a, b] = [await newProduct(5), await newProduct(5)];
    // Half the orders name the products in the opposite order, which would invite deadlocks.
    const replies = await Promise.all(
      Array.from({ length: 20 }, (_, i) => {
        const items = [a, b].map(({ id }) => ({ productId: id, quantity: 1 }));
        return post("/orders", {
          customerId: customer.id,
          items: i % 2 ? items : items.reverse(),
        });
      }),
    );
    const count = (status: number) => replies.filter((r) => r.status === status).length;
    assert.deepEqual([count(201), count(409)], [5, 15]);
    assert.deepEqual([await stockOf(a.id), await stockOf(b.id)], [0, 0]);
  });
});

describe("cancelling orders", () => {
  test("returns the cancelled order and puts stock back", async () => {
    const [customer, product] = [await newCustomer(), await newProduct(5)];
    const order = await newOrder(customer.id, product.id, 3);
    const reply = await post(`/orders/${order.id}/cancel`);
    assert.deepEqual(reply, { status: 200, body: { ...order, status: "cancelled" } });
    assert.equal(await stockOf(product.id), 5);
    assertError(await post(`/orders/${order.id}/cancel`), 409);
    assert.equal(await stockOf(product.id), 5);
  });

  test("succeeds once when requests race", async () => {
    const [customer, product] = [await newCustomer(), await newProduct(5)];
    const order = await newOrder(customer.id, product.id, 3);
    const replies = await Promise.all(
      Array.from({ length: 8 }, () => post(`/orders/${order.id}/cancel`)),
    );
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, ...Array(7).fill(409)]);
    assert.equal(await stockOf(product.id), 5);
  });

  test("404 when missing, 400 when the id is malformed", async () => {
    assertError(await post(`/orders/${MISSING}/cancel`), 404);
    assertError(await post("/orders/abc/cancel"), 400);
    assertError(await get(`/orders/${MISSING}`), 404);
    assertError(await get("/orders/abc"), 400);
  });
});

describe("listing orders", () => {
  const ids = (reply: Reply) => reply.body.orders.map((o: { id: number }) => o.id);

  test("pages newest first, without gaps when timestamps tie", async () => {
    const [customer, product] = [await newCustomer(), await newProduct(10)];
    const orders = [];
    for (let i = 0; i < 5; i++) orders.push(await newOrder(customer.id, product.id));
    const createdAt = new Date();
    await db.orm.public.Order.where({ customerId: customer.id }).updateAndCount({ createdAt });
    const expected = orders.map((o) => o.id).reverse();

    const seen: number[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const reply = await get(
        `/orders?customerId=${customer.id}&limit=2${cursor ? `&cursor=${cursor}` : ""}`,
      );
      assert.equal(reply.status, 200);
      seen.push(...ids(reply));
      sizes.push(reply.body.orders.length);
      cursor = reply.body.nextCursor;
    } while (cursor);
    assert.deepEqual(seen, expected);
    assert.deepEqual(sizes, [2, 2, 1]);

    // A last page that is exactly full has no next cursor either.
    const full = await get(`/orders?customerId=${customer.id}&limit=5`);
    assert.equal(full.body.nextCursor, null);
  });

  test("sorts by creation time, not id", async () => {
    const [customer, product] = [await newCustomer(), await newProduct(10)];
    const first = await newOrder(customer.id, product.id);
    const second = await newOrder(customer.id, product.id);
    await db.orm.public.Order.where({ id: second.id }).updateFirst({ createdAt: new Date(0) });
    const page1 = await get(`/orders?customerId=${customer.id}&limit=1`);
    assert.deepEqual(ids(page1), [first.id]);
    const page2 = await get(
      `/orders?customerId=${customer.id}&limit=1&cursor=${page1.body.nextCursor}`,
    );
    assert.deepEqual(ids(page2), [second.id]);
  });

  test("filters by customer and status, together or alone", async () => {
    const [customer, product] = [await newCustomer(), await newProduct(50)];
    const placed = await newOrder(customer.id, product.id);
    const { id } = await newOrder(customer.id, product.id);
    const cancelled = (await post(`/orders/${id}/cancel`)).body;

    const filtered = await get(`/orders?customerId=${customer.id}&status=placed`);
    assert.deepEqual(filtered.body, { orders: [placed], nextCursor: null });
    assert.deepEqual((await get("/orders?status=cancelled&limit=1")).body.orders, [cancelled]);
    assert.deepEqual((await get("/orders?limit=2")).body.orders, [cancelled, placed]);
    assert.deepEqual((await get(`/orders?customerId=${MISSING}`)).body, {
      orders: [],
      nextCursor: null,
    });
  });

  test("returns 20 orders by default", async () => {
    const [customer, product] = [await newCustomer(), await newProduct(50)];
    for (let i = 0; i < 21; i++) await newOrder(customer.id, product.id);
    const reply = await get(`/orders?customerId=${customer.id}`);
    assert.equal(reply.body.orders.length, 20);
    assert.equal(typeof reply.body.nextCursor, "string");
  });

  test("reject invalid queries", async () => {
    for (const query of [
      "limit=0",
      "limit=101",
      "limit=abc",
      "status=shipped",
      "status=placed&status=cancelled",
      "customerId=abc",
      "cursor=nonsense",
    ]) {
      assertError(await get(`/orders?${query}`), 400);
    }
  });
});

test("an unknown route is a JSON 404", async () => {
  assertError(await get("/nope"), 404);
});
