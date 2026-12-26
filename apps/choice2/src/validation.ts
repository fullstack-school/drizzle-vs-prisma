import { z } from 'zod';
import { HttpError } from './errors.ts';
import { orderStatus } from './schema.ts';

const INT4_MAX = 2_147_483_647;

const text = z
  .string()
  .trim()
  .min(1)
  // Postgres text cannot hold NUL.
  .refine((s) => !s.includes('\0'), 'must not contain null characters');
const id = z.int().positive();
const digits = z.string().regex(/^\d+$/, 'must be a whole number').transform(Number);

export const idParam = z.object({ id: digits.pipe(id) });

export const productBody = z.object({
  name: text,
  priceCents: z.int().min(0).max(INT4_MAX),
  stock: z.int().min(0).max(INT4_MAX),
});

export const customerBody = z.object({
  name: text,
  email: z.string().trim().max(254).pipe(z.email()),
});

export const orderBody = z.object({
  customerId: id,
  items: z
    .array(z.object({ productId: id, quantity: z.int().min(1).max(INT4_MAX) }))
    .min(1),
});
export type OrderInput = z.infer<typeof orderBody>;

export type Cursor = { createdAt: Date; id: number };

export const encodeCursor = ({ createdAt, id }: Cursor) =>
  Buffer.from(`${createdAt.getTime()}.${id}`).toString('base64url');

const cursor = z.string().transform((value, ctx): Cursor => {
  const match = /^(\d{1,15})\.(\d{1,15})$/.exec(Buffer.from(value, 'base64url').toString());
  const createdAt = new Date(Number(match?.[1]));
  // Later years are valid Dates but not in a format Postgres reads.
  if (!match || !(createdAt.getTime() < Date.UTC(10_000, 0))) {
    ctx.addIssue({ code: 'custom', message: 'is not a valid cursor' });
    return z.NEVER;
  }
  return { createdAt, id: Number(match[2]) };
});

export const orderListQuery = z.object({
  customerId: digits.pipe(id).optional(),
  status: z.enum(orderStatus.enumValues).optional(),
  limit: digits.pipe(z.int().min(1).max(100)).default(20),
  cursor: cursor.optional(),
});
export type OrderListQuery = z.infer<typeof orderListQuery>;

/** Validates untrusted input, turning any problem into a 400. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => (issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
    .join('; ');
  throw new HttpError(400, message);
}
