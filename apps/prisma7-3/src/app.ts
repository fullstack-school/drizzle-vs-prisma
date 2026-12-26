import express, { type ErrorRequestHandler } from "express";
import { HttpError } from "./errors.ts";
import { Prisma, type PrismaClient } from "./generated/prisma/client.ts";
import { cancelOrder, createOrder, customerSummary, getOrder, listOrders } from "./orders.ts";
import { customerBody, idParams, orderBody, orderListQuery, parse, productBody } from "./validation.ts";

export function createApp(prisma: PrismaClient) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/products", async (req, res) => {
    res.status(201).json(await prisma.product.create({ data: parse(productBody, req.body) }));
  });

  app.get("/products/:id", async (req, res) => {
    const product = await prisma.product.findUnique({ where: parse(idParams, req.params) });
    if (!product) throw new HttpError(404, "Product not found");
    res.json(product);
  });

  app.post("/customers", async (req, res) => {
    const data = parse(customerBody, req.body);
    try {
      res.status(201).json(await prisma.customer.create({ data }));
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new HttpError(409, "Email is already taken");
      }
      throw err;
    }
  });

  app.get("/customers/:id/summary", async (req, res) => {
    res.json(await customerSummary(prisma, parse(idParams, req.params).id));
  });

  app.post("/orders", async (req, res) => {
    res.status(201).json(await createOrder(prisma, parse(orderBody, req.body)));
  });

  app.get("/orders", async (req, res) => {
    res.json(await listOrders(prisma, parse(orderListQuery, req.query)));
  });

  app.get("/orders/:id", async (req, res) => {
    res.json(await getOrder(prisma, parse(idParams, req.params).id));
  });

  app.post("/orders/:id/cancel", async (req, res) => {
    res.json(await cancelOrder(prisma, parse(idParams, req.params).id));
  });

  app.use(() => {
    throw new HttpError(404, "Route not found");
  });

  const onError: ErrorRequestHandler = (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    // Express and its body parser set a 4xx status on errors the client caused,
    // such as malformed JSON.
    if (err?.status >= 400 && err.status < 500) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(onError);

  return app;
}
