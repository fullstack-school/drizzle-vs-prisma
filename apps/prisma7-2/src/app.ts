import express, { type ErrorRequestHandler } from 'express';
import { Prisma } from './generated/prisma/client.ts';
import type { PrismaClient } from './db.ts';
import { HttpError } from './errors.ts';
import * as orders from './orders.ts';
import { customerBody, idParams, orderBody, orderListQuery, parse, productBody } from './validation.ts';

export function createApp(prisma: PrismaClient) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.post('/products', async (req, res) => {
    const data = parse(productBody, req.body);
    res.status(201).json(await prisma.product.create({ data }));
  });

  app.get('/products/:id', async (req, res) => {
    const { id } = parse(idParams, req.params);
    const product = await prisma.product.findUnique({ where: { id } });
    if (!product) throw new HttpError(404, `Product ${id} not found`);
    res.json(product);
  });

  app.post('/customers', async (req, res) => {
    const data = parse(customerBody, req.body);
    try {
      res.status(201).json(await prisma.customer.create({ data }));
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new HttpError(409, 'Email is already taken');
      }
      throw error;
    }
  });

  app.get('/customers/:id/summary', async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await orders.customerSummary(prisma, id));
  });

  app.post('/orders', async (req, res) => {
    const input = parse(orderBody, req.body);
    res.status(201).json(await orders.createOrder(prisma, input));
  });

  app.get('/orders', async (req, res) => {
    const query = parse(orderListQuery, req.query);
    res.json(await orders.listOrders(prisma, query));
  });

  app.get('/orders/:id', async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await orders.getOrder(prisma, id));
  });

  app.post('/orders/:id/cancel', async (req, res) => {
    const { id } = parse(idParams, req.params);
    res.json(await orders.cancelOrder(prisma, id));
  });

  app.use((req) => {
    throw new HttpError(404, `No route for ${req.method} ${req.path}`);
  });

  const onError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    // Express and its body parser also put a 4xx status on errors caused by the client.
    const status = error?.status;
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      res.status(status).json({ error: error.message });
      return;
    }
    console.error(error);
    res.status(500).json({ error: 'Internal server error' });
  };
  app.use(onError);

  return app;
}
