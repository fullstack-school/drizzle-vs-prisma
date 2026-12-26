import { and, asc, desc, eq, inArray, sql, sum, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db, Tx } from './db.ts';
import { HttpError } from './errors.ts';
import { customers, orderItems, orders, products } from './schema.ts';
import { encodeCursor, type orderBody, type orderListQuery } from './validation.ts';

/** Loads orders in the shape the API returns, newest first. */
async function findOrders(db: Db | Tx, where: SQL | undefined, limit: number) {
  const rows = await db.query.orders.findMany({
    columns: { id: true, status: true, createdAt: true },
    with: {
      customer: { columns: { id: true, name: true, email: true } },
      items: {
        columns: { quantity: true, unitPriceCents: true },
        with: { product: { columns: { id: true, name: true } } },
        orderBy: asc(orderItems.id),
      },
    },
    where,
    orderBy: [desc(orders.createdAt), desc(orders.id)],
    limit,
  });
  return rows.map(({ id, status, createdAt, customer, items }) => ({
    id,
    status,
    createdAt,
    totalCents: items.reduce((total, item) => total + item.quantity * item.unitPriceCents, 0),
    customer,
    items,
  }));
}

export async function getOrder(db: Db | Tx, id: number) {
  const [order] = await findOrders(db, eq(orders.id, id), 1);
  if (!order) throw new HttpError(404, `Order ${id} not found`);
  return order;
}

export async function listOrders(db: Db, query: z.output<typeof orderListQuery>) {
  const { customerId, status, limit, cursor } = query;
  const where = and(
    customerId === undefined ? undefined : eq(orders.customerId, customerId),
    status && eq(orders.status, status),
    cursor &&
      sql`(${orders.createdAt}, ${orders.id}) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::bigint)`,
  );
  // One extra row tells us whether there is another page.
  const rows = await findOrders(db, where, limit + 1);
  const page = rows.slice(0, limit);
  return { orders: page, nextCursor: rows.length > limit ? encodeCursor(page.at(-1)!) : null };
}

/**
 * Locks products until the transaction ends. Always in id order, so that
 * transactions touching the same products queue up instead of deadlocking.
 */
const lockProducts = (tx: Tx, where: SQL) =>
  tx.select().from(products).where(where).orderBy(asc(products.id)).for('no key update');

/** Takes an order's quantities out of stock, or puts them back. Lock the products first. */
async function moveStock(tx: Tx, orderId: number, direction: 'take' | 'return') {
  // An order may list the same product more than once.
  const moved = tx
    .select({ productId: orderItems.productId, quantity: sum(orderItems.quantity).as('moved_quantity') })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .groupBy(orderItems.productId)
    .as('moved');
  const operator = direction === 'take' ? sql`-` : sql`+`;
  await tx
    .update(products)
    .set({ stock: sql`${products.stock} ${operator} ${moved.quantity}` })
    .from(moved)
    .where(eq(products.id, moved.productId));
}

export function placeOrder(db: Db, { customerId, items }: z.output<typeof orderBody>) {
  return db.transaction(async (tx) => {
    const customer = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId));
    if (customer.length === 0) throw new HttpError(404, `Customer ${customerId} not found`);

    const wanted = new Map<number, number>();
    for (const { productId, quantity } of items) {
      wanted.set(productId, (wanted.get(productId) ?? 0) + quantity);
    }

    const locked = await lockProducts(tx, inArray(products.id, [...wanted.keys()]));
    const productsById = new Map(locked.map((product) => [product.id, product]));
    for (const productId of wanted.keys()) {
      if (!productsById.has(productId)) throw new HttpError(404, `Product ${productId} not found`);
    }

    let totalCents = 0;
    for (const [productId, quantity] of wanted) {
      const { stock, priceCents } = productsById.get(productId)!;
      if (stock < quantity) {
        throw new HttpError(409, `Not enough stock for product ${productId}: ${stock} left, ${quantity} wanted`);
      }
      totalCents += quantity * priceCents;
    }
    if (!Number.isSafeInteger(totalCents)) throw new HttpError(400, 'Order total is too large');

    const [order] = await tx.insert(orders).values({ customerId }).returning({ id: orders.id });
    await tx.insert(orderItems).values(
      items.map(({ productId, quantity }) => ({
        orderId: order!.id,
        productId,
        quantity,
        unitPriceCents: productsById.get(productId)!.priceCents,
      })),
    );
    await moveStock(tx, order!.id, 'take');
    return getOrder(tx, order!.id);
  });
}

export function cancelOrder(db: Db, id: number) {
  return db.transaction(async (tx) => {
    // The status condition lets only one of several concurrent cancels through.
    const cancelled = await tx
      .update(orders)
      .set({ status: 'cancelled' })
      .where(and(eq(orders.id, id), eq(orders.status, 'placed')))
      .returning({ id: orders.id });
    const order = await getOrder(tx, id);
    if (cancelled.length === 0) throw new HttpError(409, `Order ${id} is already cancelled`);

    await lockProducts(tx, inArray(products.id, order.items.map((item) => item.product.id)));
    await moveStock(tx, id, 'return');
    return order;
  });
}
