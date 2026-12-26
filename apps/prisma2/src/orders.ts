import { optionalFilters } from "@prisma/orm-postgres/orm-client";
import type { Db, Tx } from "./db.ts";
import { badRequest, conflict, notFound } from "./errors.ts";
import { encodeCursor, type NewOrder, type OrderListQuery } from "./validation.ts";

/** Orders with exactly the fields the API returns. Works on the client and in a transaction. */
function ordersForResponse(db: Db | Tx) {
  return db.orm.public.Order.select("id", "status", "createdAt", "totalCents")
    .include("customer", (customer) => customer.select("id", "name", "email"))
    .include("items", (item) =>
      item
        .select("quantity", "unitPriceCents")
        .orderBy((i) => i.id.asc())
        .include("product", (product) => product.select("id", "name")),
    );
}

export async function getOrder(db: Db | Tx, id: number) {
  const order = await ordersForResponse(db).where({ id }).first();
  if (!order) throw notFound("order");
  return order;
}

export async function listOrders(db: Db, { customerId, status, limit, cursor }: OrderListQuery) {
  // One extra row tells us whether there is another page.
  const rows = await ordersForResponse(db)
    .with(optionalFilters({ customerId, status }))
    .orderBy([(o) => o.createdAt.desc(), (o) => o.id.desc()])
    // The cursor compares with an OR, which cannot narrow an index scan; the plain bound can.
    .with((q) => cursor && q.cursor(cursor).where((o) => o.createdAt.lte(cursor.createdAt)))
    .limit(limit + 1)
    .all();
  const orders = rows.slice(0, limit);
  const last = orders.at(-1);
  return { orders, nextCursor: last && rows.length > limit ? encodeCursor(last) : null };
}

/** Total quantity per product, in product id order: an order may name a product more than once. */
function quantityByProduct(items: readonly { productId: number; quantity: number }[]) {
  const totals = new Map<number, number>();
  for (const { productId, quantity } of items) {
    totals.set(productId, (totals.get(productId) ?? 0) + quantity);
  }
  return [...totals].sort(([a], [b]) => a - b);
}

export async function placeOrder(db: Db, { customerId, items }: NewOrder) {
  return db.transaction(async (tx) => {
    const customer = await tx.orm.public.Customer.select("id").where({ id: customerId }).first();
    if (!customer) throw notFound("customer");

    // Lock the products so that stock cannot change between the check and the update.
    // Every transaction locks them in id order, so two orders cannot deadlock.
    const wanted = quantityByProduct(items);
    const productIds = wanted.map(([id]) => id);
    const rows = await tx.query(
      tx.sql.public.Product.select("id", "name", "priceCents", "stock")
        .where((f, fns) => fns.in(f.id, productIds))
        .orderBy("id")
        .forNoKeyUpdate()
        .build(),
    );
    const products = new Map(rows.map((row) => [row.id, row]));
    const product = (id: number) => {
      const found = products.get(id);
      if (!found) throw notFound(`product ${id}`);
      return found;
    };

    // Look every product up first: a missing product is reported before a lack of stock.
    const lines = items.map(({ productId, quantity }) => ({
      productId,
      quantity,
      unitPriceCents: product(productId).priceCents,
    }));
    for (const [id, quantity] of wanted) {
      if (product(id).stock < quantity) throw conflict(`not enough stock for product ${id}`);
    }
    const totalCents = lines.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0);
    if (!Number.isSafeInteger(totalCents)) throw badRequest("order total is too large");

    for (const [id, quantity] of wanted) await changeStock(tx, id, -quantity);
    const order = await tx.orm.public.Order.create({ customerId, totalCents });
    await tx.orm.public.OrderItem.createAndCount(
      lines.map((line) => ({ ...line, orderId: order.id })),
    );
    return getOrder(tx, order.id);
  });
}

export async function cancelOrder(db: Db, id: number) {
  return db.transaction(async (tx) => {
    // The status filter makes this safe to race: only one request can match the placed order.
    const cancelled = await tx.orm.public.Order.where({ id, status: "placed" }).updateAndCount({
      status: "cancelled",
    });
    const order = await getOrder(tx, id);
    if (cancelled === 0) throw conflict("order is already cancelled");

    const items = await tx.orm.public.OrderItem.select("productId", "quantity")
      .where({ orderId: id })
      .all();
    for (const [productId, quantity] of quantityByProduct(items)) {
      await changeStock(tx, productId, quantity);
    }
    return order;
  });
}

async function changeStock(tx: Tx, productId: number, change: number) {
  await tx.execute(
    tx.sql.public.Product.update((f, fns) => ({ stock: fns.add(f.stock, change) }))
      .where((f, fns) => fns.eq(f.id, productId))
      .build(),
  );
}
