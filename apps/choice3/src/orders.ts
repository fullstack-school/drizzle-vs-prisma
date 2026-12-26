import { and, asc, count, desc, eq, inArray, sql, sum } from 'drizzle-orm';
import type { Db, Tx } from './db.ts';
import { HttpError } from './errors.ts';
import { customers, orderItems, orders, products } from './schema.ts';
import { encodeCursor, type NewOrder, type OrderListQuery } from './validation.ts';

/** Selects exactly the public shape of an order. */
const orderShape = {
  columns: { id: true, status: true, createdAt: true, totalCents: true },
  with: {
    customer: { columns: { id: true, name: true, email: true } },
    items: {
      columns: { quantity: true, unitPriceCents: true },
      with: { product: { columns: { id: true, name: true } } },
      orderBy: asc(orderItems.line),
    },
  },
} as const;

export async function getOrder(db: Db | Tx, id: number) {
  const order = await db.query.orders.findFirst({ ...orderShape, where: eq(orders.id, id) });
  if (!order) throw new HttpError(404, `Order ${id} not found`);
  return order;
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
    limit: limit + 1, // one extra row tells us whether there is another page
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { orders: page, nextCursor: last && rows.length > limit ? encodeCursor(last) : null };
}

/**
 * Locks products until the transaction ends. Always in id order, so that
 * transactions touching the same products cannot deadlock.
 */
function lockProducts(tx: Tx, ids: number[]) {
  return tx
    .select()
    .from(products)
    .where(inArray(products.id, ids))
    .orderBy(asc(products.id))
    .for('no key update');
}

/** Takes an order's quantities out of stock (-1) or puts them back (1). */
async function moveStock(tx: Tx, orderId: number, direction: 1 | -1) {
  // An order may list the same product on several lines.
  const moved = tx
    .select({
      productId: orderItems.productId,
      quantity: sql<number>`sum(${orderItems.quantity})`.as('moved_quantity'),
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .groupBy(orderItems.productId)
    .as('moved');
  await tx
    .update(products)
    .set({ stock: sql`${products.stock} + ${direction}::int * ${moved.quantity}` })
    .from(moved)
    .where(eq(products.id, moved.productId));
}

export function placeOrder(db: Db, { customerId, items }: NewOrder) {
  return db.transaction(async (tx) => {
    const customer = await tx.query.customers.findFirst({ where: eq(customers.id, customerId) });
    if (!customer) throw new HttpError(404, `Customer ${customerId} not found`);

    const wanted = new Map<number, number>();
    for (const { productId, quantity } of items) {
      wanted.set(productId, (wanted.get(productId) ?? 0) + quantity);
    }

    const locked = await lockProducts(tx, [...wanted.keys()]);
    const byId = new Map(locked.map((p) => [p.id, p]));
    const lines = items.map(({ productId, quantity }, line) => {
      const product = byId.get(productId);
      if (!product) throw new HttpError(404, `Product ${productId} not found`);
      return { line, productId, quantity, unitPriceCents: product.priceCents };
    });
    for (const product of locked) {
      if (product.stock < wanted.get(product.id)!) {
        throw new HttpError(409, `Not enough stock for product ${product.id}`);
      }
    }

    const totalCents = lines.reduce((total, l) => total + l.quantity * l.unitPriceCents, 0);
    if (!Number.isSafeInteger(totalCents)) throw new HttpError(400, 'Order total is too large');

    const [order] = await tx
      .insert(orders)
      .values({ customerId, totalCents })
      .returning({ id: orders.id });
    const orderId = order!.id;
    await tx.insert(orderItems).values(lines.map((l) => ({ ...l, orderId })));
    await moveStock(tx, orderId, -1);
    return getOrder(tx, orderId);
  });
}

export function cancelOrder(db: Db, id: number) {
  return db.transaction(async (tx) => {
    // The status condition lets only one of several concurrent cancels through.
    const [cancelled] = await tx
      .update(orders)
      .set({ status: 'cancelled' })
      .where(and(eq(orders.id, id), eq(orders.status, 'placed')))
      .returning({ id: orders.id });
    const order = await getOrder(tx, id); // 404 if there is no such order
    if (!cancelled) throw new HttpError(409, `Order ${id} is already cancelled`);

    await lockProducts(
      tx,
      order.items.map((i) => i.product.id),
    );
    await moveStock(tx, id, 1);
    return order;
  });
}

export async function customerSummary(db: Db, customerId: number) {
  const [row] = await db
    .select({ orderCount: count(orders.id), totalCents: sum(orders.totalCents) })
    .from(customers)
    .leftJoin(orders, and(eq(orders.customerId, customers.id), eq(orders.status, 'placed')))
    .where(eq(customers.id, customerId))
    .groupBy(customers.id);
  if (!row) throw new HttpError(404, `Customer ${customerId} not found`);
  return { customerId, orderCount: row.orderCount, totalCents: Number(row.totalCents ?? 0) };
}
