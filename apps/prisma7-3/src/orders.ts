import { HttpError } from "./errors.ts";
import type { Prisma, PrismaClient } from "./generated/prisma/client.ts";
import { encodeCursor, INT4_MAX, type OrderInput, type OrderListInput } from "./validation.ts";

const orderSelect = {
  id: true,
  status: true,
  createdAt: true,
  totalCents: true,
  customer: { select: { id: true, name: true, email: true } },
  items: {
    select: {
      quantity: true,
      unitPriceCents: true,
      product: { select: { id: true, name: true } },
    },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.OrderSelect;

type OrderRow = Prisma.OrderGetPayload<{ select: typeof orderSelect }>;

const toJson = (order: OrderRow) => ({ ...order, totalCents: Number(order.totalCents) });

/**
 * Total quantity per product, in ascending product id order. Every transaction
 * locks product rows in this order, so concurrent ones cannot deadlock.
 */
function quantitiesByProduct(items: { productId: number; quantity: number }[]) {
  const totals = new Map<number, number>();
  for (const { productId, quantity } of items) {
    totals.set(productId, (totals.get(productId) ?? 0) + quantity);
  }
  return [...totals].sort(([a], [b]) => a - b);
}

export async function createOrder(prisma: PrismaClient, { customerId, items }: OrderInput) {
  const quantities = quantitiesByProduct(items);

  const order = await prisma.$transaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: customerId }, select: { id: true } });
    if (!customer) throw new HttpError(404, "Customer not found");

    const known = await tx.product.count({ where: { id: { in: quantities.map(([id]) => id) } } });
    if (known < quantities.length) throw new HttpError(404, "Product not found");

    const prices = new Map<number, number>();
    for (const [id, quantity] of quantities) {
      // Checking and taking the stock in one UPDATE means concurrent orders
      // cannot oversell. A sum over INT4_MAX exceeds any possible stock.
      const [product] =
        quantity > INT4_MAX
          ? []
          : await tx.product.updateManyAndReturn({
              where: { id, stock: { gte: quantity } },
              data: { stock: { decrement: quantity } },
              select: { priceCents: true },
            });
      if (!product) throw new HttpError(409, `Not enough stock for product ${id}`);
      prices.set(id, product.priceCents);
    }

    const lines = items.map((item) => ({ ...item, unitPriceCents: prices.get(item.productId)! }));
    const totalCents = lines.reduce((sum, l) => sum + BigInt(l.quantity) * BigInt(l.unitPriceCents), 0n);
    if (totalCents > Number.MAX_SAFE_INTEGER) throw new HttpError(400, "Order total is too large");

    return tx.order.create({
      data: { customerId, totalCents, items: { createMany: { data: lines } } },
      select: orderSelect,
    });
  });
  return toJson(order);
}

export async function getOrder(prisma: PrismaClient, id: number) {
  const order = await prisma.order.findUnique({ where: { id }, select: orderSelect });
  if (!order) throw new HttpError(404, "Order not found");
  return toJson(order);
}

export async function listOrders(prisma: PrismaClient, query: OrderListInput) {
  const { customerId, status, limit, cursor } = query;
  const rows = await prisma.order.findMany({
    where: {
      customerId,
      status,
      ...(cursor && {
        createdAt: { lte: cursor.createdAt },
        OR: [{ createdAt: { lt: cursor.createdAt } }, { id: { lt: cursor.id } }],
      }),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1, // one extra row tells us whether there is another page
    select: orderSelect,
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    orders: page.map(toJson),
    nextCursor: last && rows.length > limit ? encodeCursor(last) : null,
  };
}

export async function cancelOrder(prisma: PrismaClient, id: number) {
  const order = await prisma.$transaction(async (tx) => {
    // The status condition lets only one of several concurrent cancels through.
    const { count } = await tx.order.updateMany({
      where: { id, status: "placed" },
      data: { status: "cancelled" },
    });
    const found = await tx.order.findUnique({ where: { id }, select: orderSelect });
    if (!found) throw new HttpError(404, "Order not found");
    if (count === 0) throw new HttpError(409, "Order is already cancelled");

    const items = found.items.map((i) => ({ productId: i.product.id, quantity: i.quantity }));
    for (const [productId, quantity] of quantitiesByProduct(items)) {
      await tx.product.update({
        where: { id: productId },
        data: { stock: { increment: quantity } },
      });
    }
    return found;
  });
  return toJson(order);
}

export async function customerSummary(prisma: PrismaClient, customerId: number) {
  const customer = await prisma.customer.findUnique({ where: { id: customerId }, select: { id: true } });
  if (!customer) throw new HttpError(404, "Customer not found");
  const { _count, _sum } = await prisma.order.aggregate({
    where: { customerId, status: "placed" },
    _count: true,
    _sum: { totalCents: true },
  });
  return { customerId, orderCount: _count, totalCents: Number(_sum.totalCents ?? 0) };
}
