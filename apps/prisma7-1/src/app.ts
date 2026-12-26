import express, { type ErrorRequestHandler } from "express";
import type { Db } from "./db.ts";
import { conflict, notFound } from "./errors.ts";
import { Prisma } from "./generated/prisma/client.ts";
import { cancelOrder, customerSummary, getOrder, listOrders, placeOrder } from "./orders.ts";
import { customerBody, idParams, listQuery, orderBody, parse, productBody } from "./validation.ts";

export function createApp(db: Db) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/products", async (req, res) => {
    res.status(201).json(await db.product.create({ data: parse(productBody, req.body) }));
  });

  app.get("/products/:id", async (req, res) => {
    const product = await db.product.findUnique({ where: parse(idParams, req.params) });
    if (!product) throw notFound("Product");
    res.json(product);
  });

  app.post("/customers", async (req, res) => {
    const data = parse(customerBody, req.body);
    try {
      res.status(201).json(await db.customer.create({ data }));
    } catch (err) {
      // P2002: unique constraint violation; email is the only one a client can hit.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw conflict("Email is already taken");
      }
      throw err;
    }
  });

  app.get("/customers/:id/summary", async (req, res) => {
    res.json(await customerSummary(db, parse(idParams, req.params).id));
  });

  app.post("/orders", async (req, res) => {
    res.status(201).json(await placeOrder(db, parse(orderBody, req.body)));
  });

  app.get("/orders", async (req, res) => {
    res.json(await listOrders(db, parse(listQuery, req.query)));
  });

  app.get("/orders/:id", async (req, res) => {
    res.json(await getOrder(db, parse(idParams, req.params).id));
  });

  app.post("/orders/:id/cancel", async (req, res) => {
    res.json(await cancelOrder(db, parse(idParams, req.params).id));
  });

  app.use(() => {
    throw notFound("Route");
  });

  const handleError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    // HttpError, and Express's own errors for bad JSON, oversized bodies etc.
    if (err instanceof Error && "status" in err) {
      const status = Number(err.status);
      if (status >= 400 && status < 500) {
        res.status(status).json({ error: err.message });
        return;
      }
    }
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(handleError);

  return app;
}
