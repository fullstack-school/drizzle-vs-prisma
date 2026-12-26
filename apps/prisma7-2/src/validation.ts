import { z } from 'zod';
import { OrderStatus } from './generated/prisma/enums.ts';
import { HttpError } from './errors.ts';

/** Largest value of a Postgres INTEGER column. */
export const MAX_INT = 2_147_483_647;

const text = z
  .string()
  .refine((s) => s.trim() !== '', 'must not be blank')
  .refine((s) => !s.includes('\0'), 'must not contain null characters');
const count = z.int().min(0).max(MAX_INT);
const positive = z.int().min(1).max(MAX_INT);
const numeric = z.string().regex(/^\d+$/, 'must be a whole number').transform(Number);
const idString = numeric.pipe(positive);

export const idParams = z.object({ id: idString });

export const productBody = z.object({ name: text, priceCents: count, stock: count });

export const customerBody = z.object({ name: text, email: z.email().max(254) });

export const orderBody = z.object({
  customerId: positive,
  items: z.array(z.object({ productId: positive, quantity: positive })).min(1),
});

export interface Cursor {
  createdAt: Date;
  id: number;
}

export function encodeCursor({ createdAt, id }: Cursor): string {
  return Buffer.from(`${createdAt.getTime()}.${id}`).toString('base64url');
}

const cursor = z.string().transform((value, ctx): Cursor => {
  const match = /^(\d{1,15})\.(\d{1,10})$/.exec(Buffer.from(value, 'base64url').toString());
  const decoded = { createdAt: new Date(Number(match?.[1])), id: Number(match?.[2]) };
  // Re-encoding rejects strings that merely decode to something cursor-like.
  if (!match || decoded.id > MAX_INT || encodeCursor(decoded) !== value) {
    ctx.addIssue({ code: 'custom', message: 'is not a valid cursor' });
    return z.NEVER;
  }
  return decoded;
});

export const orderListQuery = z.object({
  customerId: idString.optional(),
  status: z.enum(OrderStatus).optional(),
  limit: numeric.pipe(z.int().min(1).max(100)).default(20),
  cursor: cursor.optional(),
});

export type OrderInput = z.infer<typeof orderBody>;
export type OrderListInput = z.infer<typeof orderListQuery>;

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const path = issue?.path.join('.') || 'request';
  throw new HttpError(400, `${path}: ${issue?.message ?? 'invalid'}`);
}
