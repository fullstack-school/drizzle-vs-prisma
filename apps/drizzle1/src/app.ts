import { and, countDistinct, eq, sql } from 'drizzle-orm';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { Db } from './db.ts';
import { HttpError } from './errors.ts';
import { cancelOrder, getOrder, listOrders, placeOrder } from './orders.ts';
import { customers, orderItems, orders, products } from './schema.ts';
import { idParam, newCustomer, newOrder, newProduct, orderListQuery, parse } from './validation.ts';

const pathId = (req: Request) => parse(idParam, req.params.id, 'id');

export function createApp(db: Db) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post('/products', async (req, res) => {
    const [product] = await db.insert(products).values(parse(newProduct, req.body, 'body')).returning();
    res.status(201).json(product);
  });

  app.get('/products/:id', async (req, res) => {
    const id = pathId(req);
    const [product] = await db.select().from(products).where(eq(products.id, id));
    if (!product) throw new HttpError(404, `Product ${id} not found`);
    res.json(product);
  });

  app.post('/customers', async (req, res) => {
    const [customer] = await db
      .insert(customers)
      .values(parse(newCustomer, req.body, 'body'))
      .onConflictDoNothing({ target: customers.email })
      .returning();
    if (!customer) throw new HttpError(409, 'That email is already taken');
    res.status(201).json(customer);
  });

  app.get('/customers/:id/summary', async (req, res) => {
    const id = pathId(req);
    const [summary] = await db
      .select({
        customerId: customers.id,
        orderCount: countDistinct(orders.id),
        totalCents: sql`coalesce(sum(${orderItems.quantity}::bigint * ${orderItems.unitPriceCents}), 0)`.mapWith(Number),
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
    res.status(201).json(await placeOrder(db, parse(newOrder, req.body, 'body')));
  });

  app.get('/orders', async (req, res) => {
    res.json(await listOrders(db, parse(orderListQuery, req.query, 'query')));
  });

  app.get('/orders/:id', async (req, res) => {
    res.json(await getOrder(db, pathId(req)));
  });

  app.post('/orders/:id/cancel', async (req, res) => {
    res.json(await cancelOrder(db, pathId(req)));
  });

  app.use((req) => {
    throw new HttpError(404, `No route for ${req.method} ${req.path}`);
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    // Express's own errors, such as malformed JSON, carry a 4xx status too.
    const status = err instanceof Error && 'status' in err ? Number(err.status) : 500;
    if (status >= 400 && status < 500) {
      res.status(status).json({ error: (err as Error).message });
    } else {
      console.error(err);
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  return app;
}
