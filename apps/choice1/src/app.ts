import { and, eq, sql } from "drizzle-orm";
import express, { type ErrorRequestHandler } from "express";
import type { Db } from "./db.ts";
import { HttpError } from "./errors.ts";
import { cancelOrder, getOrder, listOrders, placeOrder } from "./orders.ts";
import { customers, orderItems, orders, products } from "./schema.ts";
import { idParams, newCustomer, newOrder, newProduct, orderQuery, parse } from "./validation.ts";

export function createApp(db: Db) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/products", async (req, res) => {
    const [product] = await db.insert(products).values(parse(newProduct, req.body)).returning();
    res.status(201).json(product);
  });

  app.get("/products/:id", async (req, res) => {
    const { id } = parse(idParams, req.params);
    const [product] = await db.select().from(products).where(eq(products.id, id));
    if (!product) throw new HttpError(404, `Product ${id} not found`);
    res.json(product);
  });

  app.post("/customers", async (req, res) => {
    const [customer] = await db
      .insert(customers)
      .values(parse(newCustomer, req.body))
      .onConflictDoNothing()
      .returning();
    if (!customer) throw new HttpError(409, "Email is already taken");
    res.status(201).json(customer);
  });

  app.get("/customers/:id/summary", async (req, res) => {
    const { id } = parse(idParams, req.params);
    const [summary] = await db
      .select({
        customerId: customers.id,
        orderCount: sql`count(distinct ${orders.id})`.mapWith(Number),
        totalCents:
          sql`coalesce(sum(${orderItems.quantity}::bigint * ${orderItems.unitPriceCents}), 0)`.mapWith(
            Number,
          ),
      })
      .from(customers)
      .leftJoin(orders, and(eq(orders.customerId, customers.id), eq(orders.status, "placed")))
      .leftJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(eq(customers.id, id))
      .groupBy(customers.id);
    if (!summary) throw new HttpError(404, `Customer ${id} not found`);
    res.json(summary);
  });

  app.post("/orders", async (req, res) => {
    res.status(201).json(await placeOrder(db, parse(newOrder, req.body)));
  });

  app.get("/orders", async (req, res) => {
    res.json(await listOrders(db, parse(orderQuery, req.query)));
  });

  app.get("/orders/:id", async (req, res) => {
    res.json(await getOrder(db, parse(idParams, req.params).id));
  });

  app.post("/orders/:id/cancel", async (req, res) => {
    res.json(await cancelOrder(db, parse(idParams, req.params).id));
  });

  app.use((req) => {
    throw new HttpError(404, `No route for ${req.method} ${req.path}`);
  });

  const handleError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    // Express's own errors, such as malformed JSON, also carry a 4xx status.
    if (err instanceof Error && "status" in err) {
      const { status, message } = err;
      if (typeof status === "number" && status >= 400 && status < 500) {
        res.status(status).json({ error: message });
        return;
      }
    }
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(handleError);

  return app;
}
