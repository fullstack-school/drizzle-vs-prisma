import { and, asc, desc, eq, inArray, sql, sum } from 'drizzle-orm';
import type { Db } from './db.ts';
import { HttpError } from './errors.ts';
import { customers, orderItems, orders, products } from './schema.ts';
import { encodeCursor, type NewOrder, type OrderListQuery } from './validation.ts';

/** The columns and relations that make up an order in the API. */
const orderShape = {
  columns: { id: true, status: true, createdAt: true },
  with: {
    customer: true,
    items: {
      columns: { quantity: true, unitPriceCents: true },
      orderBy: asc(orderItems.id),
      with: { product: { columns: { id: true, name: true } } },
    },
  },
} as const;

type PricedItem = { quantity: number; unitPriceCents: number };

const totalCents = (items: PricedItem[]) =>
  items.reduce((total, item) => total + item.quantity * item.unitPriceCents, 0);

type OrderRow<Customer, Item> = {
  id: number;
  status: 'placed' | 'cancelled';
  createdAt: Date;
  customer: Customer;
  items: Item[];
};

function present<Customer, Item extends PricedItem>(row: OrderRow<Customer, Item>) {
  const { id, status, createdAt, customer, items } = row;
  return { id, status, createdAt, totalCents: totalCents(items), customer, items };
}

export async function getOrder(db: Db, id: number) {
  const order = await db.query.orders.findFirst({ ...orderShape, where: eq(orders.id, id) });
  if (!order) throw new HttpError(404, `Order ${id} not found`);
  return present(order);
}

export async function listOrders(db: Db, { customerId, status, limit, cursor }: OrderListQuery) {
  const rows = await db.query.orders.findMany({
    ...orderShape,
    where: and(
      customerId === undefined ? undefined : eq(orders.customerId, customerId),
      status && eq(orders.status, status),
      cursor &&
        sql`(${orders.createdAt}, ${orders.id}) < (${sql.param(cursor.createdAt, orders.createdAt)}, ${cursor.id})`,
    ),
    orderBy: [desc(orders.createdAt), desc(orders.id)],
    limit: limit + 1, // the extra row tells whether there is another page
  });
  const page = rows.slice(0, limit);
  return {
    orders: page.map((row) => present(row)),
    nextCursor: rows.length > limit ? encodeCursor(page.at(-1)!) : null,
  };
}

/** Locks products against stock changes. Always in id order, so that transactions cannot deadlock. */
function lockProducts(tx: Db, ids: number[]) {
  return tx
    .select()
    .from(products)
    .where(inArray(products.id, ids))
    .orderBy(asc(products.id))
    .for('no key update');
}

/** Takes an order's quantities out of stock, or puts them back. The products must be locked. */
async function moveStock(tx: Db, orderId: number, direction: 'out' | 'in') {
  const moved = tx
    .select({ productId: orderItems.productId, quantity: sum(orderItems.quantity).as('moved_quantity') })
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

export function placeOrder(db: Db, { customerId, items }: NewOrder) {
  // A product may appear on several lines; stock is checked against their sum.
  const wanted = new Map<number, number>();
  for (const { productId, quantity } of items) {
    wanted.set(productId, (wanted.get(productId) ?? 0) + quantity);
  }

  return db.transaction(async (tx) => {
    const [customer] = await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, customerId));
    if (!customer) throw new HttpError(404, `Customer ${customerId} not found`);

    const locked = await lockProducts(tx, [...wanted.keys()]);
    const found = new Map(locked.map((product) => [product.id, product]));
    for (const id of wanted.keys()) {
      if (!found.has(id)) throw new HttpError(404, `Product ${id} not found`);
    }
    for (const [id, quantity] of wanted) {
      const { stock } = found.get(id)!;
      if (stock < quantity) {
        throw new HttpError(409, `Not enough stock of product ${id}: ${quantity} ordered, ${stock} left`);
      }
    }

    const lines = items.map((item) => ({ ...item, unitPriceCents: found.get(item.productId)!.priceCents }));
    if (!Number.isSafeInteger(totalCents(lines))) throw new HttpError(400, 'The order total is too large');

    const [order] = await tx.insert(orders).values({ customerId }).returning({ id: orders.id });
    const orderId = order!.id;
    await tx.insert(orderItems).values(lines.map((line) => ({ ...line, orderId })));
    await moveStock(tx, orderId, 'out');
    return getOrder(tx, orderId);
  });
}

export function cancelOrder(db: Db, id: number) {
  return db.transaction(async (tx) => {
    // The status condition lets only one of several concurrent cancellations through.
    const cancelled = await tx
      .update(orders)
      .set({ status: 'cancelled' })
      .where(and(eq(orders.id, id), eq(orders.status, 'placed')))
      .returning({ id: orders.id });
    const order = await getOrder(tx, id);
    if (cancelled.length === 0) throw new HttpError(409, `Order ${id} is already cancelled`);

    await lockProducts(tx, order.items.map((item) => item.product.id));
    await moveStock(tx, id, 'in');
    return order;
  });
}
