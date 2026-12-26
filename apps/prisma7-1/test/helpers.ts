import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import type { AddressInfo } from "node:net";
import { after } from "node:test";
import { promisify } from "node:util";
import { createApp } from "../src/app.ts";
import { createDb, type Db } from "../src/db.ts";

const DEFAULT_URL = "postgres://postgres:postgres@localhost:5433/prisma7_1";

/**
 * Each test file gets its own Postgres schema, built by `npm run migrate`, so
 * files can run in parallel and never touch the data in the public schema.
 */
export function testUrl(name: string): string {
  const url = new URL(process.env.DATABASE_URL ?? DEFAULT_URL);
  url.searchParams.set("schema", `shop_test_${name}`);
  return url.href;
}

export async function migrate(url: string) {
  await promisify(execFile)("npm", ["run", "migrate"], {
    env: { ...process.env, DATABASE_URL: url },
  });
}

export async function setup(name: string) {
  const url = testUrl(name);
  const db: Db = createDb(url);
  const dropSchema = () =>
    db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "shop_test_${name}" CASCADE`);
  await dropSchema();
  await migrate(url);

  const server = createApp(db).listen(0);
  let emails = 0;
  after(async () => {
    server.close();
    await dropSchema();
    await db.$disconnect();
  });

  // Bodies are `any` on purpose: the tests assert their shape at runtime.
  async function request(method: string, path: string, body?: unknown) {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://localhost:${port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }

  async function create(path: string, body: unknown) {
    const res = await request("POST", path, body);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  }

  return {
    db,
    url,
    get: (path: string) => request("GET", path),
    post: (path: string, body?: unknown) => request("POST", path, body),
    product: (fields: object = {}) =>
      create("/products", { name: "Mug", priceCents: 500, stock: 10, ...fields }),
    customer: (fields: object = {}) =>
      create("/customers", { name: "Ada", email: `c${++emails}@example.com`, ...fields }),
    order: (customerId: number, ...items: [productId: number, quantity: number][]) =>
      create("/orders", {
        customerId,
        items: items.map(([productId, quantity]) => ({ productId, quantity })),
      }),
    stock: async (id: number) => (await request("GET", `/products/${id}`)).body.stock,
  };
}

export function assertError(res: { status: number; body: any }, status: number) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.deepEqual(Object.keys(res.body), ["error"]);
  assert.equal(typeof res.body.error, "string");
}
