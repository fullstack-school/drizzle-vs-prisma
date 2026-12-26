#!/usr/bin/env -S node
import type { Contract as End } from '../../snapshots/98772de7ab7035053b632b4452c7e2ec49fe69ea9638611c8bede64cb9e17b91/contract';
import endContract from '../../snapshots/98772de7ab7035053b632b4452c7e2ec49fe69ea9638611c8bede64cb9e17b91/contract.json' with { type: 'json' };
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
          col('orderId', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('productId', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('quantity', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('unitPriceCents', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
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
          col('createdAt', 'timestamptz(3)', {
            notNull: true,
            default: fn(sql`now()`),
            codecRef: { codecId: 'pg/timestamptz-date@1', typeParams: { precision: 3 } },
          }),
          col('customerId', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('id', 'BIGSERIAL', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
          col('status', 'text', {
            notNull: true,
            default: lit('placed'),
            codecRef: { codecId: 'pg/text@1' },
          }),
          col('totalCents', 'int8', { notNull: true, codecRef: { codecId: 'pg/int8number@1' } }),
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
          col('priceCents', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
          col('stock', 'int4', { notNull: true, codecRef: { codecId: 'pg/int4@1' } }),
        ],
        constraints: [
          primaryKey(['id']),
          checkExpression('products_price_not_negative_e06f6a4c', sql`"priceCents" >= 0`),
          checkExpression('products_stock_not_negative_fd296d5d', sql`stock >= 0`),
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
        index: 'order_items_orderId_idx_d284871b',
        columns: ['orderId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'order_items',
        index: 'order_items_productId_idx_5858600a',
        columns: ['productId'],
      }),
      this.createIndex({
        schema: 'public',
        table: 'orders',
        index: 'orders_createdAt_id_idx_2f257393',
        columns: [
          { name: 'createdAt', direction: 'desc' },
          { name: 'id', direction: 'desc' },
        ],
      }),
      this.createIndex({
        schema: 'public',
        table: 'orders',
        index: 'orders_customerId_createdAt_id_idx_d18c06d0',
        columns: [
          'customerId',
          { name: 'createdAt', direction: 'desc' },
          { name: 'id', direction: 'desc' },
        ],
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'order_items',
        foreignKey: {
          name: 'order_items_orderId_fkey',
          columns: ['orderId'],
          references: { schema: 'public', table: 'orders', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'order_items',
        foreignKey: {
          name: 'order_items_productId_fkey',
          columns: ['productId'],
          references: { schema: 'public', table: 'products', columns: ['id'] },
        },
      }),
      this.addForeignKey({
        schema: 'public',
        table: 'orders',
        foreignKey: {
          name: 'orders_customerId_fkey',
          columns: ['customerId'],
          references: { schema: 'public', table: 'customers', columns: ['id'] },
        },
      }),
    ];
  }
}

MigrationCLI.run(import.meta.url, M);
