import { and, asc, desc, eq, inArray, sql, sum } from 'drizzle-orm';
import type { Db, Tx } from './db.ts';
import { HttpError } from './errors.ts';
import { customers, orderItems, orders, products } from './schema.ts';
import { encodeCursor, type OrderInput, type OrderListQuery } from './validation.ts';

/** The columns and relations that make up an order in a response. */
const orderShape = {
  columns: { id: true, status: true, createdAt: true },
  with: {
    customer: true,
    items: {
      columns: { quantity: true, unitPriceCents: true },
      with: { product: { columns: { id: true, name: true } } },
      orderBy: asc(orderItems.id),
    },
  },
} as const;

const totalOf = (items: { quantity: number; unitPriceCents: number }[]) =>
  items.reduce((total, item) => total + item.quantity * item.unitPriceCents, 0);

const withTotal = <T extends { items: { quantity: number; unitPriceCents: number }[] }>(order: T) => ({
  ...order,
  totalCents: totalOf(order.items),
});

export async function getOrder(db: Db | Tx, id: number) {
  const order = await db.query.orders.findFirst({ ...orderShape, where: eq(orders.id, id) });
  if (!order) throw new HttpError(404, `Order ${id} not found`);
  return withTotal(order);
}

export async function listOrders(db: Db, { customerId, status, limit, cursor }: OrderListQuery) {
  const rows = await db.query.orders.findMany({
    ...orderShape,
    where: and(
      customerId === undefined ? undefined : eq(orders.customerId, customerId),
      status && eq(orders.status, status),
      cursor &&
        sql`(${orders.createdAt}, ${orders.id}) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::bigint)`,
    ),
    orderBy: [desc(orders.createdAt), desc(orders.id)],
    limit: limit + 1, // the extra row tells us whether there is another page
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    orders: page.map(withTotal),
    nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
  };
}

/**
 * Locks products until the transaction ends. Always in id order, so that
 * transactions touching the same products queue up instead of deadlocking.
 */
const lockProducts = (tx: Tx, ids: number[]) =>
  tx
    .select()
    .from(products)
    .where(inArray(products.id, ids))
    .orderBy(asc(products.id))
    .for('no key update');

/** Takes an order's quantities out of stock, or puts them back. Lock the products first. */
async function moveStock(tx: Tx, orderId: number, direction: 'take' | 'return') {
  const moved = tx
    .select({
      productId: orderItems.productId,
      quantity: sum(orderItems.quantity).as('moved_quantity'),
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .groupBy(orderItems.productId)
    .as('moved');
  await tx
    .update(products)
    .set({
      stock:
        direction === 'take'
          ? sql`${products.stock} - ${moved.quantity}`
          : sql`${products.stock} + ${moved.quantity}`,
    })
    .from(moved)
    .where(eq(products.id, moved.productId));
}

export function createOrder(db: Db, { customerId, items }: OrderInput) {
  return db.transaction(async (tx) => {
    const [customer] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, customerId));
    if (!customer) throw new HttpError(404, `Customer ${customerId} not found`);

    // The same product may appear on several lines; stock has to cover their sum.
    const wanted = new Map<number, number>();
    for (const { productId, quantity } of items) {
      wanted.set(productId, (wanted.get(productId) ?? 0) + quantity);
    }

    const locked = await lockProducts(tx, [...wanted.keys()]);
    const byId = new Map(locked.map((product) => [product.id, product]));
    const lines = items.map(({ productId, quantity }) => {
      const product = byId.get(productId);
      if (!product) throw new HttpError(404, `Product ${productId} not found`);
      return { productId, quantity, unitPriceCents: product.priceCents };
    });
    for (const product of locked) {
      if (product.stock < wanted.get(product.id)!) {
        throw new HttpError(409, `Not enough stock for product ${product.id}`);
      }
    }
    if (!Number.isSafeInteger(totalOf(lines))) throw new HttpError(400, 'Order total is too large');

    const [order] = await tx.insert(orders).values({ customerId }).returning({ id: orders.id });
    const orderId = order!.id;
    await tx.insert(orderItems).values(lines.map((line) => ({ ...line, orderId })));
    await moveStock(tx, orderId, 'take');
    return getOrder(tx, orderId);
  });
}

export function cancelOrder(db: Db, id: number) {
  return db.transaction(async (tx) => {
    // Only one of several concurrent cancels can match the 'placed' row.
    const [cancelled] = await tx
      .update(orders)
      .set({ status: 'cancelled' })
      .where(and(eq(orders.id, id), eq(orders.status, 'placed')))
      .returning({ id: orders.id });
    const order = await getOrder(tx, id);
    if (!cancelled) throw new HttpError(409, `Order ${id} is already cancelled`);

    await lockProducts(tx, order.items.map((item) => item.product.id));
    await moveStock(tx, id, 'return');
    return order;
  });
}
