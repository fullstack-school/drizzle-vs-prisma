#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/91d00dd63c474cad9ad6a840eef3bd6274a1f02fe0ea09bc149f50517b1eef85/contract';
import endContract from '../../snapshots/91d00dd63c474cad9ad6a840eef3bd6274a1f02fe0ea09bc149f50517b1eef85/contract.json' with { type: 'json' };
import {
  Migration,
  MigrationCLI,
  checkExpression,
  col,
  fn,
  lit,
  primaryKey,
  sql,
} from '@prisma/orm-postgres/migration';

export default class M extends Migration<never, End> {
  override readonly endContractJson = endContract;

  override get operations() {
    return [
      this.createSchema({ schema: 'public' }),
      this.createTable({
        schema: 'public',
        table: 'customers',
        columns: [
          col('email', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
        ],
        constraints: [primaryKey(['id'])],
      }),
      this.createTable({
        schema: 'public',
        table: 'order_items',
        columns: [
          col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('order_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('product_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('quantity', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('unit_price_cents', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('order_items_quantity_positive_4402679f', sql`quantity > 0`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'orders',
        columns: [
          col('created_at', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('customer_id', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('placed'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('total_cents', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('orders_status_check_73cdac98', sql`"status" IN ('placed', 'cancelled')`),
        ],
      }),
      this.createTable({
        schema: 'public',
        table: 'products',
        columns: [
          col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('name', 'text', { notNull: true, codecRef: { codecId: 'pg/text@1' } }),
          col('price_cents', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('stock', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('products_price_cents_nonnegative_e66f0bc2', sql`price_cents >= 0`),
          checkExpression('products_stock_nonnegative_fd296d5d', sql`stock >= 0`),
        ],
      }),
      this.addUnique({
        schema: 'public',
        table: 'customers',
        constraint: 'customers_email_key',
        columns: ['email'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'order_items',
        index: 'order_items_order_id_idx_39ad19ad',
        columns: ['order_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'order_items',
        index: 'order_items_product_id_idx_22a2b7d2',
        columns: ['product_id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'orders',
        index: 'orders_created_at_id_idx_d7da240a',
        columns: ['created_at', 'id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'orders',
        index: 'orders_customer_page_d302fd3e',
        columns: ['customer_id', 'created_at', 'id'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'orders',
        index: 'orders_status_created_at_id_idx_4ee1ea67',
        columns: ['status', 'created_at', 'id'],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'order_items',
        foreignKey: {
          name: 'order_items_order_id_fkey',
          columns: ['order_id'],
          references: { schema: 'public', table: 'orders', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'order_items',
        foreignKey: {
          name: 'order_items_product_id_fkey',
          columns: ['product_id'],
          references: { schema: 'public', table: 'products', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'orders',
        foreignKey: {
          name: 'orders_customer_id_fkey',
          columns: ['customer_id'],
          references: { schema: 'public', table: 'customers', columns: ['id'] },
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
