import { relations, sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const id = () => bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity();

export const orderStatus = pgEnum("order_status", ["placed", "cancelled"]);

export const products = pgTable(
  "products",
  {
    id: id(),
    name: text().notNull(),
    priceCents: integer("price_cents").notNull(),
    stock: integer().notNull(),
  },
  (t) => [
    check("products_price_cents_check", sql`${t.priceCents} >= 0`),
    check("products_stock_check", sql`${t.stock} >= 0`),
  ],
);

export const customers = pgTable(
  "customers",
  {
    id: id(),
    name: text().notNull(),
    email: text().notNull(),
  },
  // Emails keep the case they were given in, but are unique regardless of it.
  (t) => [uniqueIndex("customers_email_unique").on(sql`lower(${t.email})`)],
);

export const orders = pgTable(
  "orders",
  {
    id: id(),
    customerId: bigint("customer_id", { mode: "number" })
      .notNull()
      .references(() => customers.id),
    status: orderStatus().notNull().default("placed"),
    // Millisecond precision, so a JS Date (and so a cursor) holds the exact value.
    createdAt: timestamp("created_at", { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  // Each serves the newest-first listing by a backward scan.
  (t) => [
    index("orders_created_at_idx").on(t.createdAt, t.id),
    index("orders_customer_idx").on(t.customerId, t.createdAt, t.id),
    index("orders_status_idx").on(t.status, t.createdAt, t.id),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    id: id(),
    orderId: bigint("order_id", { mode: "number" })
      .notNull()
      .references(() => orders.id),
    productId: bigint("product_id", { mode: "number" })
      .notNull()
      .references(() => products.id),
    quantity: integer().notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
  },
  (t) => [
    index("order_items_order_idx").on(t.orderId),
    check("order_items_quantity_check", sql`${t.quantity} > 0`),
    check("order_items_unit_price_cents_check", sql`${t.unitPriceCents} >= 0`),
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
