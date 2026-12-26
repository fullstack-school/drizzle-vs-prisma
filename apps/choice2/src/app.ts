import { and, countDistinct, eq, sql } from 'drizzle-orm';
import express, { type ErrorRequestHandler } from 'express';
import type { Db } from './db.ts';
import { HttpError } from './errors.ts';
import { cancelOrder, createOrder, getOrder, listOrders } from './orders.ts';
import { customers, orderItems, orders, products } from './schema.ts';
import { customerBody, idParam, orderBody, orderListQuery, parse, productBody } from './validation.ts';

export function createApp(db: Db) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post('/products', async (req, res) => {
    const [product] = await db.insert(products).values(parse(productBody, req.body)).returning();
    res.status(201).json(product);
  });

  app.get('/products/:id', async (req, res) => {
    const { id } = parse(idParam, req.params);
    const [product] = await db.select().from(products).where(eq(products.id, id));
    if (!product) throw new HttpError(404, `Product ${id} not found`);
    res.json(product);
  });

  app.post('/customers', async (req, res) => {
    const [customer] = await db
      .insert(customers)
      .values(parse(customerBody, req.body))
      .onConflictDoNothing()
      .returning();
    if (!customer) throw new HttpError(409, 'Email is already taken');
    res.status(201).json(customer);
  });

  app.get('/customers/:id/summary', async (req, res) => {
    const { id } = parse(idParam, req.params);
    const [summary] = await db
      .select({
        customerId: customers.id,
        orderCount: countDistinct(orders.id),
        totalCents:
          sql`coalesce(sum(${orderItems.quantity}::bigint * ${orderItems.unitPriceCents}), 0)`.mapWith(Number),
      })
      .from(customers)
      .leftJoin(orders, and(eq(orders.customerId, customers.id), eq(orders.status, 'placed')))
      .leftJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(eq(customers.id, id))
      .groupBy(customers.id);
    if (!summary) throw new HttpError(404, `Customer ${id} not found`);
    res.json(summary);
  });

  app.post('/orders', async (req, res) => {
    res.status(201).json(await createOrder(db, parse(orderBody, req.body)));
  });

  app.get('/orders', async (req, res) => {
    res.json(await listOrders(db, parse(orderListQuery, req.query)));
  });

  app.get('/orders/:id', async (req, res) => {
    res.json(await getOrder(db, parse(idParam, req.params).id));
  });

  app.post('/orders/:id/cancel', async (req, res) => {
    res.json(await cancelOrder(db, parse(idParam, req.params).id));
  });

  app.use((req) => {
    throw new HttpError(404, `No route for ${req.method} ${req.path}`);
  });

  app.use(handleError);
  return app;
}

const handleError: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  // Express's own errors (malformed JSON, body too large...) carry a 4xx status too.
  if (err.status >= 400 && err.status < 500) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
};
