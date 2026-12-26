import assert from "node:assert/strict";
import { test } from "node:test";
import { assertError, setup } from "./helpers.ts";

const api = await setup("catalog");

test("creates and reads a product", async () => {
  const res = await api.post("/products", { name: "Mug", priceCents: 1250, stock: 3 });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { id: res.body.id, name: "Mug", priceCents: 1250, stock: 3 });
  assert.deepEqual(await api.get(`/products/${res.body.id}`), { status: 200, body: res.body });
  assertError(await api.get("/products/999999"), 404);
});

test("creates a customer; a taken email is a 409", async () => {
  const input = { name: "Grace", email: "grace@example.com" };
  const res = await api.post("/customers", input);
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { id: res.body.id, ...input });
  assertError(await api.post("/customers", { ...input, name: "Other" }), 409);
});

test("simultaneous sign-ups with one email create one customer", async () => {
  const results = await Promise.all(
    Array.from({ length: 5 }, () => api.post("/customers", { name: "X", email: "race@example.com" })),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409, 409, 409, 409]);
});

test("invalid input is a 400", async (t) => {
  const product = { name: "Mug", priceCents: 1, stock: 1 };
  const customer = { name: "Ada", email: "ada@example.com" };
  const item = { productId: 1, quantity: 1 };
  const cases: [path: string, body?: unknown][] = [
    ["/products", undefined],
    ["/products", "{not json"],
    ["/products", []],
    ["/products", { ...product, name: "  " }],
    ["/products", { ...product, name: "a\0b" }],
    ["/products", { ...product, name: 5 }],
    ["/products", { ...product, priceCents: -1 }],
    ["/products", { ...product, priceCents: 1.5 }],
    ["/products", { ...product, priceCents: "1" }],
    ["/products", { ...product, stock: -1 }],
    ["/products", { ...product, stock: 2 ** 31 }],
    ["/products", { name: "Mug", priceCents: 1 }],
    ["/customers", { ...customer, email: "nope" }],
    ["/customers", { email: customer.email }],
    ["/orders", { customerId: 1 }],
    ["/orders", { customerId: 1, items: [] }],
    ["/orders", { customerId: "1", items: [item] }],
    ["/orders", { customerId: 1, items: [{ ...item, quantity: 0 }] }],
    ["/orders", { customerId: 1, items: [{ ...item, quantity: 1.5 }] }],
    ["/orders", { customerId: 1, items: [{ quantity: 1 }] }],
    ["/orders/abc/cancel"],
  ];
  for (const [path, body] of cases) {
    await t.test(`POST ${path} ${JSON.stringify(body)}`, async () => {
      assertError(await api.post(path, body), 400);
    });
  }
  const urls = [
    "/products/abc",
    "/products/0",
    "/products/99999999999",
    "/products/%",
    "/orders/1.5",
    "/customers/x/summary",
    "/orders?limit=0",
    "/orders?limit=101",
    "/orders?limit=ten",
    "/orders?limit=1&limit=2",
    "/orders?status=shipped",
    "/orders?customerId=x",
    "/orders?cursor=garbage",
  ];
  for (const url of urls) {
    await t.test(`GET ${url}`, async () => assertError(await api.get(url), 400));
  }
});

test("an unknown route is a JSON 404", async () => {
  assertError(await api.get("/nope"), 404);
});
