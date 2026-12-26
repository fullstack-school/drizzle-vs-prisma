import { and, asc, desc, eq, inArray, sql, sum } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db, Tx } from './db.ts';
import { HttpError } from './errors.ts';
import { customers, orderItems, orders, products } from './schema.ts';
import { encodeCursor, type newOrder, type orderListQuery } from './validation.ts';

/** What to load for each order, in the shape the API returns. */
const orderShape = {
  columns: { id: true, status: true, createdAt: true },
  with: {
    customer: { columns: { id: true, name: true, email: true } },
    items: {
      columns: { quantity: true, unitPriceCents: true },
      with: { product: { columns: { id: true, name: true } } },
      orderBy: asc(orderItems.id),
    },
  },
} as const;

const totalOf = (items: { quantity: number; unitPriceCents: number }[]) =>
  items.reduce((total, item) => total + item.quantity * item.unitPriceCents, 0);

function withTotal<T extends { items: { quantity: number; unitPriceCents: number }[] }>(order: T) {
  return { ...order, totalCents: totalOf(order.items) };
}

export async function getOrder(db: Db | Tx, id: number) {
  const order = await db.query.orders.findFirst({ ...orderShape, where: eq(orders.id, id) });
  if (!order) throw new HttpError(404, `Order ${id} not found`);
  return withTotal(order);
}

export async function listOrders(db: Db, query: z.output<typeof orderListQuery>) {
  const { customerId, status, limit, cursor } = query;
  const rows = await db.query.orders.findMany({
    ...orderShape,
    where: and(
      customerId === undefined ? undefined : eq(orders.customerId, customerId),
      status && eq(orders.status, status),
      cursor &&
        sql`(${orders.createdAt}, ${orders.id}) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::bigint)`,
    ),
    orderBy: [desc(orders.createdAt), desc(orders.id)],
    limit: limit + 1, // one extra row tells us whether there is a next page
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    orders: page.map(withTotal),
    nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
  };
}

/**
 * Locks product rows until the transaction ends. Every stock change locks first, always in id order,
 * so concurrent orders for the same products queue up instead of overselling or deadlocking.
 */
function lockProducts(tx: Tx, ids: number[]) {
  return tx
    .select()
    .from(products)
    .where(inArray(products.id, ids))
    .orderBy(asc(products.id))
    .for('no key update');
}

/** Moves an order's quantities out of stock, or back in. The products must already be locked. */
async function moveStock(tx: Tx, orderId: number, direction: 'out' | 'in') {
  const moved = tx
    .select({
      productId: orderItems.productId,
      quantity: sql<number>`sum(${orderItems.quantity})::int`.as('moved_quantity'),
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .groupBy(orderItems.productId)
    .as('moved');
  await tx
    .update(products)
    .set({
      stock:
        direction === 'out'
          ? sql`${products.stock} - ${moved.quantity}`
          : sql`${products.stock} + ${moved.quantity}`,
    })
    .from(moved)
    .where(eq(products.id, moved.productId));
}

export function placeOrder(db: Db, { customerId, items }: z.output<typeof newOrder>) {
  // The same product may appear on several lines; stock has to cover their sum.
  const wanted = new Map<number, number>();
  for (const { productId, quantity } of items) {
    wanted.set(productId, (wanted.get(productId) ?? 0) + quantity);
  }

  return db.transaction(async (tx) => {
    const [customer] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, customerId));
    if (!customer) throw new HttpError(404, `Customer ${customerId} not found`);

    const found = new Map((await lockProducts(tx, [...wanted.keys()])).map((p) => [p.id, p]));
    const lines = items.map(({ productId, quantity }) => {
      const product = found.get(productId);
      if (!product) throw new HttpError(404, `Product ${productId} not found`);
      return { productId, quantity, unitPriceCents: product.priceCents };
    });
    for (const product of found.values()) {
      if (product.stock < wanted.get(product.id)!) {
        throw new HttpError(409, `Not enough stock for product ${product.id}`);
      }
    }
    if (!Number.isSafeInteger(totalOf(lines))) throw new HttpError(400, 'Order total is too large');

    const [order] = await tx.insert(orders).values({ customerId }).returning({ id: orders.id });
    const orderId = order!.id;
    await tx.insert(orderItems).values(lines.map((line) => ({ ...line, orderId })));
    await moveStock(tx, orderId, 'out');
    return getOrder(tx, orderId);
  });
}

export function cancelOrder(db: Db, id: number) {
  return db.transaction(async (tx) => {
    // Checking the status in the UPDATE itself means only one of several concurrent cancels wins.
    const [cancelled] = await tx
      .update(orders)
      .set({ status: 'cancelled' })
      .where(and(eq(orders.id, id), eq(orders.status, 'placed')))
      .returning({ id: orders.id });
    const order = await getOrder(tx, id); // 404s if there is no such order
    if (!cancelled) throw new HttpError(409, `Order ${id} is already cancelled`);

    await lockProducts(tx, [...new Set(order.items.map((item) => item.product.id))]);
    await moveStock(tx, id, 'in');
    return order;
  });
}

export async function getCustomerSummary(db: Db, customerId: number) {
  const [summary] = await db
    .select({
      customerId: customers.id,
      orderCount: sql`count(distinct ${orders.id})`.mapWith(Number),
      totalCents: sql`coalesce(${sum(sql`${orderItems.quantity}::bigint * ${orderItems.unitPriceCents}`)}, 0)`.mapWith(Number),
    })
    .from(customers)
    .leftJoin(orders, and(eq(orders.customerId, customers.id), eq(orders.status, 'placed')))
    .leftJoin(orderItems, eq(orderItems.orderId, orders.id))
    .where(eq(customers.id, customerId))
    .groupBy(customers.id);
  if (!summary) throw new HttpError(404, `Customer ${customerId} not found`);
  return summary;
}
