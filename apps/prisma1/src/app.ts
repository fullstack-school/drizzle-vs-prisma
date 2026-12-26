import express, { type ErrorRequestHandler } from 'express';
import { db } from '../prisma/db.ts';
import { HttpError } from './errors.ts';
import { cancelOrder, customerSummary, getOrder, listOrders, placeOrder } from './orders.ts';
import { idParams, newCustomer, newOrder, newProduct, orderListQuery, parse } from './validation.ts';

const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && 'sqlState' in error && error.sqlState === UNIQUE_VIOLATION;
}

export const app = express();
app.disable('x-powered-by');
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.post('/products', async (req, res) => {
  res.status(201).json(await db.orm.public.Product.create(parse(newProduct, req.body)));
});

app.get('/products/:id', async (req, res) => {
  const { id } = parse(idParams, req.params);
  const product = await db.orm.public.Product.where({ id }).first();
  if (!product) throw new HttpError(404, `Product ${id} not found`);
  res.json(product);
});

app.post('/customers', async (req, res) => {
  const input = parse(newCustomer, req.body);
  try {
    res.status(201).json(await db.orm.public.Customer.create(input));
  } catch (error) {
    if (isUniqueViolation(error)) throw new HttpError(409, 'Email is already taken');
    throw error;
  }
});

app.get('/customers/:id/summary', async (req, res) => {
  res.json(await customerSummary(parse(idParams, req.params).id));
});

app.post('/orders', async (req, res) => {
  res.status(201).json(await placeOrder(parse(newOrder, req.body)));
});

app.get('/orders', async (req, res) => {
  res.json(await listOrders(parse(orderListQuery, req.query)));
});

app.get('/orders/:id', async (req, res) => {
  res.json(await getOrder(parse(idParams, req.params).id));
});

app.post('/orders/:id/cancel', async (req, res) => {
  res.json(await cancelOrder(parse(idParams, req.params).id));
});

app.use((req) => {
  throw new HttpError(404, `No route for ${req.method} ${req.path}`);
});

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  // Express and its body parser also put a 4xx status on the errors a bad request causes.
  const status = error instanceof Error && 'status' in error ? Number(error.status) : 500;
  if (status >= 400 && status < 500) {
    res.status(status).json({ error: error.message });
    return;
  }
  console.error(error);
  res.status(500).json({ error: 'Internal server error' });
};
app.use(handleError);
