import { Prisma, type PrismaClient } from './generated/prisma/client.ts';
import { HttpError } from './errors.ts';
import { encodeCursor, MAX_INT, type OrderInput, type OrderListInput } from './validation.ts';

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
    orderBy: { id: 'asc' },
  },
} satisfies Prisma.OrderSelect;

type OrderRow = Prisma.OrderGetPayload<{ select: typeof orderSelect }>;

const toJson = (order: OrderRow) => ({ ...order, totalCents: Number(order.totalCents) });

/**
 * Total quantity per product, in ascending product id. Every transaction touches
 * product rows in this order, so concurrent ones cannot deadlock.
 */
function quantitiesByProduct(items: { productId: number; quantity: number }[]): [number, number][] {
  const totals = new Map<number, number>();
  for (const { productId, quantity } of items) {
    totals.set(productId, (totals.get(productId) ?? 0) + quantity);
  }
  return [...totals].sort(([a], [b]) => a - b);
}

export async function createOrder(prisma: PrismaClient, { customerId, items }: OrderInput) {
  const quantities = quantitiesByProduct(items);

  return prisma.$transaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new HttpError(404, `Customer ${customerId} not found`);

    const found = await tx.product.findMany({
      where: { id: { in: quantities.map(([id]) => id) } },
      select: { id: true },
    });
    const foundIds = new Set(found.map(({ id }) => id));
    const missing = quantities.find(([id]) => !foundIds.has(id));
    if (missing) throw new HttpError(404, `Product ${missing[0]} not found`);

    const prices = new Map<number, number>();
    for (const [id, quantity] of quantities) {
      // Checking and taking the stock in one statement is what prevents overselling.
      const [product] =
        quantity > MAX_INT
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
    const totalCents = lines.reduce(
      (sum, line) => sum + BigInt(line.quantity) * BigInt(line.unitPriceCents),
      0n,
    );
    if (totalCents > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new HttpError(400, 'Order total is too large');
    }

    const order = await tx.order.create({
      data: { customerId, totalCents, items: { createMany: { data: lines } } },
      select: orderSelect,
    });
    return toJson(order);
  });
}

export async function getOrder(prisma: PrismaClient, id: number) {
  const order = await prisma.order.findUnique({ where: { id }, select: orderSelect });
  if (!order) throw new HttpError(404, `Order ${id} not found`);
  return toJson(order);
}

export async function listOrders(prisma: PrismaClient, query: OrderListInput) {
  const { customerId, status, limit, cursor } = query;
  const rows = await prisma.order.findMany({
    where: {
      customerId,
      status,
      // Keyset pagination: strictly after the cursor in (createdAt, id) descending order.
      ...(cursor && {
        createdAt: { lte: cursor.createdAt },
        OR: [{ createdAt: { lt: cursor.createdAt } }, { id: { lt: cursor.id } }],
      }),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: limit + 1, // one extra row tells us whether there is another page
    select: orderSelect,
  });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    orders: page.map(toJson),
    nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
  };
}

export async function cancelOrder(prisma: PrismaClient, id: number) {
  return prisma.$transaction(async (tx) => {
    // The conditional update lets only one of several concurrent cancels through.
    const { count } = await tx.order.updateMany({
      where: { id, status: 'placed' },
      data: { status: 'cancelled' },
    });
    if (count === 0) {
      const exists = await tx.order.findUnique({ where: { id }, select: { id: true } });
      if (!exists) throw new HttpError(404, `Order ${id} not found`);
      throw new HttpError(409, `Order ${id} is already cancelled`);
    }

    const order = await tx.order.findUniqueOrThrow({ where: { id }, select: orderSelect });
    const quantities = quantitiesByProduct(
      order.items.map(({ product, quantity }) => ({ productId: product.id, quantity })),
    );
    for (const [productId, quantity] of quantities) {
      await tx.product.update({
        where: { id: productId },
        data: { stock: { increment: quantity } },
      });
    }
    return toJson(order);
  });
}

export async function customerSummary(prisma: PrismaClient, customerId: number) {
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw new HttpError(404, `Customer ${customerId} not found`);
  const { _count, _sum } = await prisma.order.aggregate({
    where: { customerId, status: 'placed' },
    _count: true,
    _sum: { totalCents: true },
  });
  return { customerId, orderCount: _count, totalCents: Number(_sum.totalCents ?? 0) };
}
