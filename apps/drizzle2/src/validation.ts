import { z } from 'zod';
import { HttpError } from './errors.ts';

const MAX_INT4 = 2_147_483_647;

const id = z.int().positive();
const idString = z
  .string()
  .regex(/^\d+$/, 'must be a positive integer')
  .transform(Number)
  .pipe(id);

const name = z
  .string()
  .max(255)
  .refine((s) => s.trim() !== '', 'must not be blank')
  // Postgres text cannot hold NUL.
  .refine((s) => !s.includes('\0'), 'must not contain NUL characters');

export const idParams = z.object({ id: idString });

export const newProduct = z.object({
  name,
  priceCents: z.int().min(0).max(MAX_INT4),
  stock: z.int().min(0).max(MAX_INT4),
});

export const newCustomer = z.object({ name, email: z.email().max(254) });

export const newOrder = z.object({
  customerId: id,
  items: z.array(z.object({ productId: id, quantity: z.int().positive() })).min(1),
});

export type Cursor = { createdAt: Date; id: number };

export function encodeCursor({ createdAt, id }: Cursor): string {
  return Buffer.from(`${createdAt.toISOString()}_${id}`).toString('base64url');
}

const cursor = z.string().transform((value, ctx): Cursor => {
  const text = Buffer.from(value, 'base64url').toString();
  const match = /^([1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)_(\d+)$/.exec(text);
  const createdAt = new Date(match?.[1] ?? NaN);
  const parsedId = id.safeParse(Number(match?.[2]));
  if (Number.isNaN(createdAt.getTime()) || !parsedId.success) {
    ctx.addIssue({ code: 'custom', message: 'is not a valid cursor' });
    return z.NEVER;
  }
  return { createdAt, id: parsedId.data };
});

export const orderListQuery = z.object({
  customerId: idString.optional(),
  status: z.enum(['placed', 'cancelled']).optional(),
  limit: z
    .string()
    .regex(/^\d+$/, 'must be an integer from 1 to 100')
    .transform(Number)
    .pipe(z.int().min(1).max(100))
    .default(20),
  cursor: cursor.optional(),
});

/** Parses untrusted input, turning any problem into a 400. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => (issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
    .join('; ');
  throw new HttpError(400, message);
}
