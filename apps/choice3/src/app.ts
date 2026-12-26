import { eq } from 'drizzle-orm';
import express, { type ErrorRequestHandler } from 'express';
import type { Db } from './db.ts';
import { HttpError } from './errors.ts';
import { cancelOrder, customerSummary, getOrder, listOrders, placeOrder } from './orders.ts';
import { customers, products } from './schema.ts';
import { idParams, newCustomer, newOrder, newProduct, orderListQuery, parse } from './validation.ts';

export function createApp(db: Db) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post('/products', async (req, res) => {
    const [product] = await db.insert(products).values(parse(newProduct, req.body)).returning();
    res.status(201).json(product);
  });

  app.get('/products/:id', async (req, res) => {
    const { id } = parse(idParams, req.params);
    const product = await db.query.products.findFirst({ where: eq(products.id, id) });
    if (!product) throw new HttpError(404, `Product ${id} not found`);
    res.json(product);
  });

  app.post('/customers', async (req, res) => {
    const [customer] = await db
      .insert(customers)
      .values(parse(newCustomer, req.body))
      .onConflictDoNothing() // the email index is the only one that can conflict
      .returning();
    if (!customer) throw new HttpError(409, 'Email is already taken');
    res.status(201).json(customer);
  });

  app.get('/customers/:id/summary', async (req, res) => {
    res.json(await customerSummary(db, parse(idParams, req.params).id));
  });

  app.post('/orders', async (req, res) => {
    res.status(201).json(await placeOrder(db, parse(newOrder, req.body)));
  });

  app.get('/orders', async (req, res) => {
    res.json(await listOrders(db, parse(orderListQuery, req.query)));
  });

  app.get('/orders/:id', async (req, res) => {
    res.json(await getOrder(db, parse(idParams, req.params).id));
  });

  app.post('/orders/:id/cancel', async (req, res) => {
    res.json(await cancelOrder(db, parse(idParams, req.params).id));
  });

  app.use((req) => {
    throw new HttpError(404, `No such endpoint: ${req.method} ${req.path}`);
  });

  app.use(errorHandler);
  return app;
}

// Express recognises error handlers by their four parameters.
const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  // Covers HttpError as well as Express's own errors, such as malformed JSON.
  if (err?.status >= 400 && err.status < 500) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
};
