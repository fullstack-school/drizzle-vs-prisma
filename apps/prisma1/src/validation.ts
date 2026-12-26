import { z } from 'zod';
import { HttpError } from './errors.ts';

// Prices and stock are stored in int4 columns.
const INT4_MAX = 2_147_483_647;

// PostgreSQL text can hold neither NUL nor unpaired surrogates.
const text = z
  .string()
  .refine((s) => s.trim() !== '', 'must not be blank')
  .refine((s) => !s.includes('\0') && s.isWellFormed(), 'contains invalid characters');

const id = z.int().positive();
const int4 = z.int().nonnegative().max(INT4_MAX);

// Query and path values arrive as strings.
const idText = z.string().regex(/^\d+$/, 'must be a positive integer').transform(Number).pipe(id);

export const idParams = z.object({ id: idText });

export const newProduct = z.object({ name: text, priceCents: int4, stock: int4 });

export const newCustomer = z.object({ name: text, email: z.email().max(254) });

export const newOrder = z.object({
  customerId: id,
  // No upper bound on quantity: more than any stock is a 409, not a 400.
  items: z.array(z.object({ productId: id, quantity: z.int().positive() })).min(1),
});

export type NewOrder = z.infer<typeof newOrder>;

export type Cursor = { createdAt: Date; id: number };

export function encodeCursor({ createdAt, id }: Cursor): string {
  return Buffer.from(`${createdAt.getTime()}_${id}`).toString('base64url');
}

const cursor = z.string().transform((value, ctx): Cursor => {
  const match = /^(\d{1,14})_(\d{1,16})$/.exec(Buffer.from(value, 'base64url').toString());
  const decoded = match && { createdAt: new Date(Number(match[1])), id: Number(match[2]) };
  if (!decoded || !Number.isSafeInteger(decoded.id)) {
    ctx.addIssue({ code: 'custom', message: 'is not a valid cursor' });
    return z.NEVER;
  }
  return decoded;
});

export const orderListQuery = z.object({
  customerId: idText.optional(),
  status: z.enum(['placed', 'cancelled']).optional(),
  limit: z
    .string()
    .regex(/^\d+$/, 'must be an integer from 1 to 100')
    .transform(Number)
    .pipe(z.int().min(1).max(100))
    .default(20),
  cursor: cursor.optional(),
});

export type OrderListQuery = z.infer<typeof orderListQuery>;

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const message = result.error.issues
    .map(({ path, message }) => (path.length > 0 ? `${path.join('.')}: ${message}` : message))
    .join('; ');
  throw new HttpError(400, message);
}
