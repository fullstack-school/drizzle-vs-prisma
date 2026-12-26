import express, { type ErrorRequestHandler } from "express";
import { type Db, isUniqueViolation } from "./db.ts";
import { conflict, notFound } from "./errors.ts";
import { cancelOrder, getOrder, listOrders, placeOrder } from "./orders.ts";
import { idParams, newCustomer, newOrder, newProduct, orderListQuery, parse } from "./validation.ts";

export function createApp(db: Db) {
  const { Customer, Order, Product } = db.orm.public;
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/products", async (req, res) => {
    const { id, name, priceCents, stock } = await Product.create(parse(newProduct, req.body));
    res.status(201).json({ id, name, priceCents, stock });
  });

  app.get("/products/:id", async (req, res) => {
    const { id } = parse(idParams, req.params);
    const product = await Product.select("id", "name", "priceCents", "stock").where({ id }).first();
    if (!product) throw notFound("product");
    res.json(product);
  });

  app.post("/customers", async (req, res) => {
    const input = parse(newCustomer, req.body);
    try {
      const { id, name, email } = await Customer.create(input);
      res.status(201).json({ id, name, email });
    } catch (error) {
      throw isUniqueViolation(error) ? conflict("email is already taken") : error;
    }
  });

  app.get("/customers/:id/summary", async (req, res) => {
    const { id } = parse(idParams, req.params);
    if (!(await Customer.select("id").where({ id }).first())) throw notFound("customer");
    const { orderCount, totalCents } = await Order.where({
      customerId: id,
      status: "placed",
    }).aggregate((a) => ({ orderCount: a.count(), totalCents: a.sum("totalCents") }));
    res.json({ customerId: id, orderCount, totalCents: totalCents ?? 0 });
  });

  app.post("/orders", async (req, res) => {
    res.status(201).json(await placeOrder(db, parse(newOrder, req.body)));
  });

  app.get("/orders", async (req, res) => {
    res.json(await listOrders(db, parse(orderListQuery, req.query)));
  });

  app.get("/orders/:id", async (req, res) => {
    res.json(await getOrder(db, parse(idParams, req.params).id));
  });

  app.post("/orders/:id/cancel", async (req, res) => {
    res.json(await cancelOrder(db, parse(idParams, req.params).id));
  });

  app.use(() => {
    throw notFound("route");
  });
  app.use(handleError);
  return app;
}

/** Sends our own errors and Express's 4xx errors (such as malformed JSON); hides the rest. */
const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  const status: unknown = error?.status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    res.status(status).json({ error: error.message });
    return;
  }
  console.error(error);
  res.status(500).json({ error: "internal server error" });
};
