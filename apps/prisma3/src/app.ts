import express, { type ErrorRequestHandler } from 'express';
import { conflict, HttpError, notFound } from './errors.ts';
import { cancelOrder, customerSummary, getOrder, listOrders, placeOrder } from './orders.ts';
import { db } from './prisma/db.ts';
import {
  customerBody,
  idParams,
  orderBody,
  orderListQuery,
  parse,
  productBody,
} from './validation.ts';

export const app = express();
app.disable('x-powered-by');
app.use(express.json());

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.post('/products', async (req, res) => {
  const product = await db.orm.public.Product.select('id', 'name', 'priceCents', 'stock').create(
    parse(productBody, req.body),
  );
  res.status(201).json(product);
});

app.get('/products/:id', async (req, res) => {
  const { id } = parse(idParams, req.params);
  const product = await db.orm.public.Product.select('id', 'name', 'priceCents', 'stock').first({
    id,
  });
  if (!product) throw notFound(`Product ${id} not found`);
  res.json(product);
});

app.post('/customers', async (req, res) => {
  const [customer] = await db.orm.public.Customer.select('id', 'name', 'email').createAll(
    [parse(customerBody, req.body)],
    { onConflict: 'skip', conflictOn: ['email'] },
  );
  if (!customer) throw conflict('Email is already taken');
  res.status(201).json(customer);
});

app.get('/customers/:id/summary', async (req, res) => {
  res.json(await customerSummary(parse(idParams, req.params).id));
});

app.post('/orders', async (req, res) => {
  res.status(201).json(await placeOrder(parse(orderBody, req.body)));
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
  throw notFound(`No route for ${req.method} ${req.path}`);
});

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  // Express and its body parser put a 4xx status on errors the client caused.
  const status: unknown = error?.status;
  if (error instanceof HttpError || (typeof status === 'number' && status >= 400 && status < 500)) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  console.error(error);
  res.status(500).json({ error: 'Internal server error' });
};
app.use(handleError);
