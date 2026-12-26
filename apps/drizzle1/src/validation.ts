import { z } from 'zod';
import { HttpError } from './errors.ts';
import { orderStatus } from './schema.ts';

const INT4_MAX = 2_147_483_647;

// Postgres text cannot hold NUL characters.
const name = z
  .string()
  .max(200)
  .refine((s) => s.trim() !== '', 'must not be blank')
  .refine((s) => !s.includes('\0'), 'must not contain NUL characters');

const id = z.int().positive();
const digits = z.string().regex(/^\d+$/, 'must be a whole number').transform(Number);
export const idParam = digits.pipe(id);

export const newProduct = z.object({
  name,
  priceCents: z.int().min(0).max(INT4_MAX),
  stock: z.int().min(0).max(INT4_MAX),
});

export const newCustomer = z.object({ name, email: z.email().max(254) });

export const newOrder = z.object({
  customerId: id,
  items: z.array(z.object({ productId: id, quantity: z.int().min(1).max(INT4_MAX) })).min(1),
});
export type NewOrder = z.infer<typeof newOrder>;

export type Cursor = { createdAt: Date; id: number };

export function encodeCursor({ createdAt, id }: Cursor): string {
  return Buffer.from(`${createdAt.getTime()}.${id}`).toString('base64url');
}

const cursor = z.string().transform((value, ctx): Cursor => {
  // The digit limits keep both numbers within what JS and Postgres can represent.
  const match = /^(\d{1,14})\.(\d{1,15})$/.exec(Buffer.from(value, 'base64url').toString());
  if (!match) {
    ctx.addIssue('is not a valid cursor');
    return z.NEVER;
  }
  return { createdAt: new Date(Number(match[1])), id: Number(match[2]) };
});

export const orderListQuery = z.object({
  customerId: idParam.optional(),
  status: z.enum(orderStatus.enumValues).optional(),
  limit: digits.pipe(z.int().min(1).max(100)).default(20),
  cursor: cursor.optional(),
});
export type OrderListQuery = z.infer<typeof orderListQuery>;

/** Validates client input, turning any problem into a 400. */
export function parse<T extends z.ZodType>(schema: T, input: unknown, label: string): z.infer<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw new HttpError(400, `${[label, ...issue.path].join('.')}: ${issue.message}`);
}
