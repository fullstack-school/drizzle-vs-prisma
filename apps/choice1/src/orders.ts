import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { Db, Tx } from "./db.ts";
import { HttpError } from "./errors.ts";
import { customers, orderItems, orders, products } from "./schema.ts";
import { encodeCursor, type newOrder, type orderQuery } from "./validation.ts";

/** Loads orders in the shape the API returns, newest first, in a single query. */
async function findOrders(db: Db | Tx, where: SQL | undefined, limit: number) {
  const rows = await db.query.orders.findMany({
    columns: { id: true, status: true, createdAt: true },
    with: {
      customer: true,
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
    totalCents: items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0),
    customer,
    items,
  }));
}

export async function getOrder(db: Db | Tx, id: number) {
  const [order] = await findOrders(db, eq(orders.id, id), 1);
  if (!order) throw new HttpError(404, `Order ${id} not found`);
  return order;
}

export async function listOrders(db: Db, query: z.output<typeof orderQuery>) {
  const { customerId, status, limit, cursor } = query;
  const where = and(
    customerId === undefined ? undefined : eq(orders.customerId, customerId),
    status === undefined ? undefined : eq(orders.status, status),
    cursor &&
      sql`(${orders.createdAt}, ${orders.id}) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::bigint)`,
  );
  // One extra row tells whether there is another page.
  const rows = await findOrders(db, where, limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { orders: page, nextCursor: last && rows.length > limit ? encodeCursor(last) : null };
}

/**
 * Locks products until the transaction ends. Always in id order, so that
 * transactions sharing several products queue up instead of deadlocking.
 */
function lockProducts(tx: Tx, ids: number[]) {
  return tx
    .select()
    .from(products)
    .where(inArray(products.id, ids))
    .orderBy(asc(products.id))
    .for("no key update");
}

/** Takes an order's quantities out of stock (-1) or puts them back (1). */
async function moveStock(tx: Tx, orderId: number, direction: 1 | -1) {
  const totals = tx
    .select({
      productId: orderItems.productId,
      quantity: sql<number>`sum(${orderItems.quantity})`.as("total_quantity"),
    })
    .from(orderItems)
    .where(eq(orderItems.orderId, orderId))
    .groupBy(orderItems.productId)
    .as("totals");
  await tx
    .update(products)
    .set({ stock: sql`${products.stock} + ${direction}::int * ${totals.quantity}` })
    .from(totals)
    .where(eq(products.id, totals.productId));
}

export function placeOrder(db: Db, { customerId, items }: z.output<typeof newOrder>) {
  return db.transaction(async (tx) => {
    const [customer] = await tx
      .select({ id: customers.id })
      .from(customers)
      .where(eq(customers.id, customerId));
    if (!customer) throw new HttpError(404, `Customer ${customerId} not found`);

    // The same product may be on several lines; its stock has to cover them all.
    const wanted = new Map<number, number>();
    for (const { productId, quantity } of items) {
      wanted.set(productId, (wanted.get(productId) ?? 0) + quantity);
    }

    const locked = await lockProducts(tx, [...wanted.keys()]);
    const productsById = new Map(locked.map((product) => [product.id, product]));
    const lines = items.map(({ productId, quantity }) => {
      const product = productsById.get(productId);
      if (!product) throw new HttpError(404, `Product ${productId} not found`);
      return { productId, quantity, unitPriceCents: product.priceCents };
    });
    for (const product of locked) {
      if (product.stock < wanted.get(product.id)!) {
        throw new HttpError(409, `Not enough stock of product ${product.id}`);
      }
    }

    const [order] = await tx.insert(orders).values({ customerId }).returning({ id: orders.id });
    const orderId = order!.id;
    await tx.insert(orderItems).values(lines.map((line) => ({ orderId, ...line })));
    await moveStock(tx, orderId, -1);
    return getOrder(tx, orderId);
  });
}

export function cancelOrder(db: Db, id: number) {
  return db.transaction(async (tx) => {
    // Matching on the status makes sure only one of several concurrent cancels wins.
    const cancelled = await tx
      .update(orders)
      .set({ status: "cancelled" })
      .where(and(eq(orders.id, id), eq(orders.status, "placed")))
      .returning({ id: orders.id });
    const order = await getOrder(tx, id);
    if (cancelled.length === 0) throw new HttpError(409, `Order ${id} is already cancelled`);

    await lockProducts(tx, order.items.map((item) => item.product.id));
    await moveStock(tx, id, 1);
    return order;
  });
}
