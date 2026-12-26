import { optionalFilters } from '@prisma/orm-postgres/orm-client';
import type { z } from 'zod';
import { badRequest, conflict, notFound } from './errors.ts';
import { db, type Queryable } from './prisma/db.ts';
import { encodeCursor, type orderBody, type orderListQuery } from './validation.ts';

/** Exactly the fields of an order that the API returns. */
const orderView = db.orm.public.Order.fragment((orders) =>
  orders
    .select('id', 'status', 'createdAt', 'totalCents')
    .include('customer', (customer) => customer.select('id', 'name', 'email'))
    .include('items', (items) =>
      items
        .select('quantity', 'unitPriceCents')
        .include('product', (product) => product.select('id', 'name'))
        .orderBy((item) => item.id.asc()),
    ),
);

export async function getOrder(id: number, client: Queryable = db) {
  const order = await client.orm.public.Order.where({ id }).with(orderView).first();
  if (!order) throw notFound(`Order ${id} not found`);
  return order;
}

/**
 * Locks products until the transaction ends and returns them by id. Locking in
 * id order keeps concurrent orders and cancellations from deadlocking.
 */
async function lockProducts(tx: Queryable, ids: number[]) {
  const products = await tx.orm.public.Product.where((product) => product.id.in(ids))
    .orderBy((product) => product.id.asc())
    .forNoKeyUpdate()
    .all();
  return new Map(products.map((product) => [product.id, product]));
}

/** Total quantity per product; an order may list the same product twice. */
function quantityByProduct(items: { productId: number; quantity: number }[]) {
  const quantities = new Map<number, number>();
  for (const { productId, quantity } of items) {
    quantities.set(productId, (quantities.get(productId) ?? 0) + quantity);
  }
  return quantities;
}

export function placeOrder({ customerId, items }: z.output<typeof orderBody>) {
  return db.transaction(async (tx) => {
    const customer = await tx.orm.public.Customer.first({ id: customerId });
    if (!customer) throw notFound(`Customer ${customerId} not found`);

    const quantities = quantityByProduct(items);
    const products = await lockProducts(tx, [...quantities.keys()]);

    const lines = items.map(({ productId, quantity }) => {
      const product = products.get(productId);
      if (!product) throw notFound(`Product ${productId} not found`);
      return { productId, quantity, unitPriceCents: product.priceCents };
    });

    for (const { id, stock } of products.values()) {
      if (stock < quantities.get(id)!) throw conflict(`Not enough stock for product ${id}`);
    }

    const totalCents = lines.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0);
    if (!Number.isSafeInteger(totalCents)) throw badRequest('Order total is too large');

    for (const { id, stock } of products.values()) {
      await tx.orm.public.Product.where({ id }).updateAll({ stock: stock - quantities.get(id)! });
    }
    const { id: orderId } = await tx.orm.public.Order.create({ customerId, totalCents });
    await tx.orm.public.OrderItem.createAndCount(lines.map((line) => ({ ...line, orderId })));

    return getOrder(orderId, tx);
  });
}

export function cancelOrder(id: number) {
  return db.transaction(async (tx) => {
    // The status filter makes this safe to race: only one request can match.
    const cancelled = await tx.orm.public.Order.where({ id, status: 'placed' }).updateAndCount({
      status: 'cancelled',
    });
    const order = await getOrder(id, tx);
    if (cancelled === 0) throw conflict(`Order ${id} is already cancelled`);

    const items = await tx.orm.public.OrderItem.where({ orderId: id })
      .select('productId', 'quantity')
      .all();
    const quantities = quantityByProduct(items);
    const products = await lockProducts(tx, [...quantities.keys()]);
    for (const { id, stock } of products.values()) {
      await tx.orm.public.Product.where({ id }).updateAll({ stock: stock + quantities.get(id)! });
    }
    return order;
  });
}

export async function listOrders(query: z.output<typeof orderListQuery>) {
  const { customerId, status, limit, cursor } = query;
  // One extra row tells whether there is another page.
  const rows = await db.orm.public.Order.with(optionalFilters({ customerId, status }))
    .with(orderView)
    .orderBy([(order) => order.createdAt.desc(), (order) => order.id.desc()])
    .with((orders) => cursor !== undefined && orders.cursor({ ...cursor }))
    .limit(limit + 1)
    .all();
  const orders = rows.slice(0, limit);
  const last = orders.at(-1);
  return { orders, nextCursor: rows.length > limit && last ? encodeCursor(last) : null };
}

export async function customerSummary(customerId: number) {
  const customer = await db.orm.public.Customer.first({ id: customerId });
  if (!customer) throw notFound(`Customer ${customerId} not found`);
  const { orderCount, totalCents } = await db.orm.public.Order.where({
    customerId,
    status: 'placed',
  }).aggregate((orders) => ({ orderCount: orders.count(), totalCents: orders.sum('totalCents') }));
  return { customerId, orderCount, totalCents: totalCents ?? 0 };
}
