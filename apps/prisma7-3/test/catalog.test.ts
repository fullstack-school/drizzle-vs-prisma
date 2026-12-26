import assert from "node:assert/strict";
import { test } from "node:test";
import { assertError, startApi } from "./helpers.ts";

const api = await startApi();

test("health", async () => {
  assert.equal((await api.get("/health")).status, 200);
});

test("creates and reads a product", async () => {
  const product = await api.product({ name: "Tea", priceCents: 250, stock: 0 });
  assert.deepEqual(product, { id: product.id, name: "Tea", priceCents: 250, stock: 0 });
  assert.deepEqual(await api.get(`/products/${product.id}`), { status: 200, body: product });
});

test("creates a customer and rejects a taken email", async () => {
  const body = { name: "Ada", email: "ada@example.com" };
  const res = await api.post("/customers", body);
  assert.deepEqual(res, { status: 201, body: { id: res.body.id, ...body } });
  assertError(await api.post("/customers", { ...body, name: "Other" }), 409);
});

test("rejects invalid products", async () => {
  const valid = { name: "Tea", priceCents: 1, stock: 1 };
  for (const change of [
    { name: undefined }, { name: " " }, { name: 1 }, { name: "a\0b" },
    { priceCents: -1 }, { priceCents: 1.5 }, { priceCents: "1" }, { priceCents: 2 ** 31 },
    { stock: -1 }, { stock: null }, { stock: 2 ** 31 },
  ]) {
    assertError(await api.post("/products", { ...valid, ...change }), 400);
  }
});

test("rejects invalid customers", async () => {
  for (const body of [{ name: "Ada" }, { email: "a@example.com" }, { name: "Ada", email: "nope" }, []]) {
    assertError(await api.post("/customers", body), 400);
  }
});

test("rejects malformed and missing bodies", async () => {
  assertError(await api.post("/products", "{"), 400);
  assertError(await api.post("/products"), 400);
});

test("unknown resources and bad ids", async () => {
  for (const path of ["/products/999999", "/products/99999999999", "/customers/999999/summary", "/nope"]) {
    assertError(await api.get(path), 404);
  }
  for (const path of ["/products/abc", "/products/1.5", "/products/%zz", "/customers/-1/summary"]) {
    assertError(await api.get(path), 400);
  }
});
