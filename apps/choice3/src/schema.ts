import { relations, sql } from 'drizzle-orm';
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const ORDER_STATUSES = ['placed', 'cancelled'] as const;

const id = () => bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity();

export const products = pgTable(
  'products',
  {
    id: id(),
    name: text('name').notNull(),
    priceCents: integer('price_cents').notNull(),
    stock: integer('stock').notNull(),
  },
  (t) => [
    check('products_price_cents_check', sql`${t.priceCents} >= 0`),
    check('products_stock_check', sql`${t.stock} >= 0`),
  ],
);

export const customers = pgTable(
  'customers',
  {
    id: id(),
    name: text('name').notNull(),
    email: text('email').notNull(),
  },
  // Addresses that differ only in case count as the same email.
  (t) => [uniqueIndex('customers_email_unique').on(sql`lower(${t.email})`)],
);

export const orders = pgTable(
  'orders',
  {
    id: id(),
    customerId: bigint('customer_id', { mode: 'number' })
      .notNull()
      .references(() => customers.id),
    status: text('status', { enum: ORDER_STATUSES }).notNull().default('placed'),
    // Fixed when the order is placed; items never change afterwards.
    totalCents: bigint('total_cents', { mode: 'number' }).notNull(),
    // Millisecond precision, so a value survives the trip through a JS Date
    // unchanged. Pagination cursors depend on that.
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    check('orders_status_check', sql`${t.status} in ('placed', 'cancelled')`),
    check('orders_total_cents_check', sql`${t.totalCents} >= 0`),
    index('orders_created_at_idx').on(t.createdAt, t.id),
    index('orders_customer_idx').on(t.customerId, t.createdAt, t.id),
    index('orders_status_idx').on(t.status, t.createdAt, t.id),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    orderId: bigint('order_id', { mode: 'number' })
      .notNull()
      .references(() => orders.id),
    line: integer('line').notNull(),
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id),
    quantity: integer('quantity').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.line] }),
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
