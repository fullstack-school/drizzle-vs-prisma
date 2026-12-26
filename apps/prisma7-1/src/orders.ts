import type { Db } from "./db.ts";
import { conflict, HttpError, notFound } from "./errors.ts";
import type { Prisma } from "./generated/prisma/client.ts";
import { encodeCursor, type ListQuery, type OrderInput } from "./validation.ts";

const orderInclude = {
  customer: true,
  items: {
    orderBy: { id: "asc" },
    include: { product: { select: { id: true, name: true } } },
  },
} satisfies Prisma.OrderInclude;

type OrderRow = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

const toOrder = (row: OrderRow) => ({
  id: row.id,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
  totalCents: Number(row.totalCents),
  customer: { id: row.customer.id, name: row.customer.name, email: row.customer.email },
  items: row.items.map(({ quantity, unitPriceCents, product }) => ({
    quantity,
    unitPriceCents,
    product: { id: product.id, name: product.name },
  })),
});

/**
 * Total quantity per product, in product id order. Every transaction that
 * changes stock locks products in this order, so they can't deadlock.
 */
function quantityByProduct(items: { productId: number; quantity: number }[]): [number, number][] {
  const totals = new Map<number, number>();
  for (const { productId, quantity } of items) {
    totals.set(productId, (totals.get(productId) ?? 0) + quantity);
  }
  return [...totals].sort(([a], [b]) => a - b);
}

export async function placeOrder(db: Db, { customerId, items }: OrderInput) {
  const quantities = quantityByProduct(items);

  const row = await db.$transaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw notFound("Customer");

    const products = await tx.product.findMany({
      where: { id: { in: quantities.map(([productId]) => productId) } },
    });
    const stock = new Map(products.map((p) => [p.id, p.stock]));
    for (const [productId, quantity] of quantities) {
      const available = stock.get(productId);
      if (available === undefined) throw notFound(`Product ${productId}`);
      if (available < quantity) throw conflict(`Not enough stock of product ${productId}`);
    }

    const prices = new Map<number, number>();
    for (const [productId, quantity] of quantities) {
      // Another order may have taken stock since the read above, so check again
      // in the same statement that takes it.
      const [updated] = await tx.product.updateManyAndReturn({
        where: { id: productId, stock: { gte: quantity } },
        data: { stock: { decrement: quantity } },
        select: { priceCents: true },
      });
      if (!updated) throw conflict(`Not enough stock of product ${productId}`);
      prices.set(productId, updated.priceCents);
    }

    const lines = items.map((item) => ({ ...item, unitPriceCents: prices.get(item.productId)! }));
    const totalCents = lines.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0);
    if (!Number.isSafeInteger(totalCents)) throw new HttpError(400, "Order total is too large");

    return tx.order.create({
      data: { customerId, totalCents, items: { create: lines } },
      include: orderInclude,
    });
  });
  return toOrder(row);
}

export async function getOrder(db: Db, id: number) {
  const row = await db.order.findUnique({ where: { id }, include: orderInclude });
  if (!row) throw notFound("Order");
  return toOrder(row);
}

export async function listOrders(db: Db, { customerId, status, limit, cursor }: ListQuery) {
  const rows = await db.order.findMany({
    where: {
      customerId,
      status,
      ...(cursor && {
        createdAt: { lte: cursor.createdAt },
        OR: [{ createdAt: { lt: cursor.createdAt } }, { id: { lt: cursor.id } }],
      }),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1, // one extra, to know whether there is another page
    include: orderInclude,
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    orders: page.map(toOrder),
    nextCursor: last && rows.length > limit ? encodeCursor(last) : null,
  };
}

export async function cancelOrder(db: Db, id: number) {
  const row = await db.$transaction(async (tx) => {
    // Checking and changing the status in one statement means that of two
    // simultaneous cancels only one returns the stock.
    const { count } = await tx.order.updateMany({
      where: { id, status: "placed" },
      data: { status: "cancelled" },
    });
    const order = await tx.order.findUnique({ where: { id }, include: orderInclude });
    if (!order) throw notFound("Order");
    if (count === 0) throw conflict("Order is already cancelled");

    for (const [productId, quantity] of quantityByProduct(order.items)) {
      await tx.product.update({
        where: { id: productId },
        data: { stock: { increment: quantity } },
      });
    }
    return order;
  });
  return toOrder(row);
}

export async function customerSummary(db: Db, customerId: number) {
  const customer = await db.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw notFound("Customer");
  const { _count, _sum } = await db.order.aggregate({
    where: { customerId, status: "placed" },
    _count: true,
    _sum: { totalCents: true },
  });
  return { customerId, orderCount: _count, totalCents: Number(_sum.totalCents ?? 0) };
}
