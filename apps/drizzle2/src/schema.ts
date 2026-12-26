import { relations, sql } from 'drizzle-orm';
import { bigint, check, index, integer, pgEnum, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

const primaryId = () => bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();

export const orderStatus = pgEnum('order_status', ['placed', 'cancelled']);

export const products = pgTable(
  'products',
  {
    id: primaryId(),
    name: text().notNull(),
    priceCents: integer('price_cents').notNull(),
    stock: integer().notNull(),
  },
  (t) => [
    check('products_price_cents_check', sql`${t.priceCents} >= 0`),
    check('products_stock_check', sql`${t.stock} >= 0`),
  ],
);

export const customers = pgTable('customers', {
  id: primaryId(),
  name: text().notNull(),
  email: text().notNull().unique(),
});

export const orders = pgTable(
  'orders',
  {
    id: primaryId(),
    customerId: bigint('customer_id', { mode: 'number' })
      .notNull()
      .references(() => customers.id),
    status: orderStatus().notNull().default('placed'),
    // Millisecond precision, so the value survives the trip through a JS Date and back in a cursor.
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  // Read backwards for "newest first".
  (t) => [
    index('orders_created_at_idx').on(t.createdAt, t.id),
    index('orders_customer_created_at_idx').on(t.customerId, t.createdAt, t.id),
    index('orders_status_created_at_idx').on(t.status, t.createdAt, t.id),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    id: primaryId(),
    orderId: bigint('order_id', { mode: 'number' })
      .notNull()
      .references(() => orders.id),
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id),
    quantity: integer().notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
  },
  (t) => [
    index('order_items_order_id_idx').on(t.orderId),
    check('order_items_quantity_check', sql`${t.quantity} > 0`),
    check('order_items_unit_price_cents_check', sql`${t.unitPriceCents} >= 0`),
  ],
);

export const ordersRelations = relations(orders, ({ one, many }) => ({
  customer: one(customers, { fields: [orders.customerId], references: [customers.id] }),
  items: many(orderItems),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, { fields: [orderItems.orderId], references: [orders.id] }),
  product: one(products, { fields: [orderItems.productId], references: [products.id] }),
}));
