import { z } from 'zod';
import { HttpError } from './errors.ts';
import { orderStatus } from './schema.ts';

const INT4_MAX = 2_147_483_647;
const MAX_CURSOR_MS = Date.parse('9999-12-31T23:59:59.999Z');

const id = z.int().positive();
const idString = z
  .string()
  .regex(/^\d+$/, 'must be a positive integer')
  .transform(Number)
  .pipe(id);
const count = z.int().min(0).max(INT4_MAX);
const name = z
  .string()
  .trim()
  .min(1)
  .max(255)
  // Postgres text cannot hold NUL.
  .refine((s) => !s.includes('\0'), 'must not contain null characters');

export const idParams = z.object({ id: idString });

export const productBody = z.object({ name, priceCents: count, stock: count });

export const customerBody = z.object({ name, email: z.email().max(254) });

export const orderBody = z.object({
  customerId: id,
  items: z.array(z.object({ productId: id, quantity: z.int().min(1).max(INT4_MAX) })).min(1),
});

export type Cursor = { createdAt: Date; id: number };

export const encodeCursor = ({ createdAt, id }: Cursor) =>
  Buffer.from(`${createdAt.getTime()}.${id}`).toString('base64url');

const cursor = z.string().transform((value, ctx): Cursor => {
  const match = /^(\d{1,15})\.(\d{1,16})$/.exec(Buffer.from(value, 'base64url').toString());
  const ms = Number(match?.[1]);
  const id = Number(match?.[2]);
  if (!match || ms > MAX_CURSOR_MS || !Number.isSafeInteger(id)) {
    ctx.addIssue({ code: 'custom', message: 'is not a valid cursor' });
    return z.NEVER;
  }
  return { createdAt: new Date(ms), id };
});

export const orderListQuery = z.object({
  customerId: idString.optional(),
  status: z.enum(orderStatus.enumValues).optional(),
  limit: z
    .string()
    .regex(/^\d+$/, 'must be an integer')
    .transform(Number)
    .pipe(z.int().min(1).max(100))
    .default(20),
  cursor: cursor.optional(),
});

/** Parses untrusted input, turning the first problem into a 400. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  const path = issue.path.join('.');
  if (!path) throw new HttpError(400, 'Expected a JSON object');
  throw new HttpError(400, `${path}: ${issue.message}`);
}
