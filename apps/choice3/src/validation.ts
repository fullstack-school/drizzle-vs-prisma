import { z } from 'zod';
import { HttpError } from './errors.ts';
import { ORDER_STATUSES } from './schema.ts';

const INT4_MAX = 2_147_483_647;

// Postgres text cannot hold NUL characters.
const name = z
  .string()
  .trim()
  .min(1)
  .refine((s) => !s.includes('\0'), 'must not contain NUL characters');

const amount = z.int().min(0).max(INT4_MAX);
const id = z.int().positive();

/** A positive integer written in decimal digits, as found in paths and query strings. */
const digits = z.string().regex(/^\d+$/, 'must be a positive integer').transform(Number);
const idText = digits.pipe(id);

export type Cursor = { createdAt: Date; id: number };

export const encodeCursor = (c: Cursor) =>
  Buffer.from(`${c.createdAt.getTime()}.${c.id}`).toString('base64url');

const cursor = z.string().transform((text, ctx): Cursor => {
  // 14 digits of milliseconds stays within the range of both Date and timestamptz.
  const match = /^(\d{1,14})\.(\d+)$/.exec(Buffer.from(text, 'base64url').toString());
  const orderId = id.safeParse(Number(match?.[2]));
  if (!match || !orderId.success) {
    ctx.addIssue({ code: 'custom', message: 'is not a valid cursor' });
    return z.NEVER;
  }
  return { createdAt: new Date(Number(match[1])), id: orderId.data };
});

export const idParams = z.object({ id: idText });

export const newProduct = z.object({ name, priceCents: amount, stock: amount });

export const newCustomer = z.object({
  name,
  email: z.string().trim().max(254).pipe(z.email()),
});

export const newOrder = z.object({
  customerId: id,
  items: z.array(z.object({ productId: id, quantity: z.int().positive() })).min(1),
});
export type NewOrder = z.infer<typeof newOrder>;

export const orderListQuery = z.object({
  customerId: idText.optional(),
  status: z.enum(ORDER_STATUSES).optional(),
  limit: digits.pipe(z.int().min(1).max(100)).default(20),
  cursor: cursor.optional(),
});
export type OrderListQuery = z.infer<typeof orderListQuery>;

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
    .join('; ');
  throw new HttpError(400, message);
}
