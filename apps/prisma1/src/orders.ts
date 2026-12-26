import { optionalFilters } from '@prisma/orm-postgres/orm-client';
import { db, type Tx } from '../prisma/db.ts';
import { HttpError } from './errors.ts';
import { encodeCursor, type NewOrder, type OrderListQuery } from './validation.ts';

/** Orders in the shape the API returns, from the client or inside a transaction. */
function orders(source: Pick<Tx, 'orm'>) {
  return source.orm.public.Order.select('id', 'status', 'createdAt', 'totalCents')
    .include('customer', (c) => c.select('id', 'name', 'email'))
    .include('items', (i) =>
      i
        .select('quantity', 'unitPriceCents')
        .include('product', (p) => p.select('id', 'name'))
        .orderBy((item) => item.id.asc()),
    );
}

/** Total quantity per product, in product id order so that every transaction locks rows in one order. */
function quantityByProduct(items: readonly { productId: number; quantity: number }[]) {
  const totals = new Map<number, number>();
  for (const { productId, quantity } of items) {
    totals.set(productId, (totals.get(productId) ?? 0) + quantity);
  }
  return [...totals].sort(([a], [b]) => a - b);
}

export async function getOrder(id: number, source: Pick<Tx, 'orm'> = db) {
  const order = await orders(source).where({ id }).first();
  if (!order) throw new HttpError(404, `Order ${id} not found`);
  return order;
}

export function placeOrder({ customerId, items }: NewOrder) {
  return db.transaction(async (tx) => {
    const customer = await tx.orm.public.Customer.select('id').where({ id: customerId }).first();
    if (!customer) throw new HttpError(404, `Customer ${customerId} not found`);

    // The locks hold stock and price still until commit.
    const quantities = quantityByProduct(items);
    const products = await tx.orm.public.Product.where((p) => p.id.in(quantities.map(([id]) => id)))
      .orderBy((p) => p.id.asc())
      .forNoKeyUpdate()
      .all();
    const productById = new Map(products.map((p) => [p.id, p]));
    const findProduct = (id: number) => {
      const product = productById.get(id);
      if (!product) throw new HttpError(404, `Product ${id} not found`);
      return product;
    };

    const lines = items.map(({ productId, quantity }) => ({
      productId,
      quantity,
      unitPriceCents: findProduct(productId).priceCents,
    }));
    for (const [productId, quantity] of quantities) {
      if (findProduct(productId).stock < quantity) {
        throw new HttpError(409, `Not enough stock for product ${productId}`);
      }
    }
    const totalCents = lines.reduce((sum, l) => sum + l.quantity * l.unitPriceCents, 0);
    if (!Number.isSafeInteger(totalCents)) throw new HttpError(400, 'Order total is too large');

    for (const [id, quantity] of quantities) {
      await tx.orm.public.Product.where({ id }).updateAndCount((p, { fns }) => ({
        stock: fns.add(p.stock, -quantity),
      }));
    }
    const { id: orderId } = await tx.orm.public.Order.select('id').create({ customerId, totalCents });
    await tx.orm.public.OrderItem.createAndCount(lines.map((line) => ({ orderId, ...line })));
    return getOrder(orderId, tx);
  });
}

export function cancelOrder(id: number) {
  return db.transaction(async (tx) => {
    // Matching on the status makes one of several concurrent cancels win.
    const cancelled = await tx.orm.public.Order.where({ id, status: 'placed' }).updateAndCount({
      status: 'cancelled',
    });
    const order = await getOrder(id, tx);
    if (cancelled === 0) throw new HttpError(409, `Order ${id} is already cancelled`);

    const items = await tx.orm.public.OrderItem.select('productId', 'quantity')
      .where({ orderId: id })
      .all();
    for (const [productId, quantity] of quantityByProduct(items)) {
      await tx.orm.public.Product.where({ id: productId }).updateAndCount((p, { fns }) => ({
        stock: fns.add(p.stock, quantity),
      }));
    }
    return order;
  });
}

export async function listOrders({ customerId, status, limit, cursor }: OrderListQuery) {
  // One row more than the page tells whether there is a next page.
  const rows = await orders(db)
    .with(optionalFilters({ customerId, status }))
    .orderBy([(o) => o.createdAt.desc(), (o) => o.id.desc()])
    .with((q) => cursor !== undefined && q.cursor(cursor))
    .limit(limit + 1)
    .all();
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { orders: page, nextCursor: rows.length > limit && last ? encodeCursor(last) : null };
}

export async function customerSummary(customerId: number) {
  const customer = await db.orm.public.Customer.select('id').where({ id: customerId }).first();
  if (!customer) throw new HttpError(404, `Customer ${customerId} not found`);
  const { orderCount, totalCents } = await db.orm.public.Order.where({
    customerId,
    status: 'placed',
  }).aggregate((a) => ({ orderCount: a.count(), totalCents: a.sum('totalCents') }));
  return { customerId, orderCount, totalCents: totalCents ?? 0 };
}
