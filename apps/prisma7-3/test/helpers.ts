import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { after } from "node:test";
import { promisify } from "node:util";
import { createApp } from "../src/app.ts";
import { createPrisma } from "../src/db.ts";

const DEFAULT_URL = "postgres://postgres:postgres@localhost:5433/prisma7_3";

/**
 * Migrates a throwaway Postgres schema with `npm run migrate`, serves the app
 * on it, and drops it when the test file finishes. Each file gets its own, so
 * files run in parallel and existing data in the database is never touched.
 */
export async function startApi() {
  const schema = `test_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(process.env.DATABASE_URL || DEFAULT_URL);
  url.searchParams.set("schema", schema);

  const prisma = createPrisma(url.href);
  after(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await prisma.$disconnect();
  });
  await promisify(execFile)("npm", ["run", "migrate"], {
    env: { ...process.env, DATABASE_URL: url.href },
  });

  const server = createApp(prisma).listen(0);
  after(() => {
    server.close();
    server.closeAllConnections();
  });
  await once(server, "listening");
  const baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;

  async function request(method: string, path: string, body?: unknown) {
    const res = await fetch(baseUrl + path, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }

  async function create(path: string, body: unknown) {
    const res = await request("POST", path, body);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  }

  return {
    get: (path: string) => request("GET", path),
    post: (path: string, body?: unknown) => request("POST", path, body),
    product: (fields = {}) => create("/products", { name: "Mug", priceCents: 500, stock: 10, ...fields }),
    customer: (fields = {}) =>
      create("/customers", { name: "Ada", email: `${randomUUID()}@example.com`, ...fields }),
    order: (customerId: number, productId: number, quantity = 1) =>
      create("/orders", { customerId, items: [{ productId, quantity }] }),
    stock: async (id: number) => (await request("GET", `/products/${id}`)).body.stock,
  };
}

export function assertError(res: { status: number; body: any }, status: number) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  assert.deepEqual(Object.keys(res.body), ["error"]);
  assert.equal(typeof res.body.error, "string");
}
