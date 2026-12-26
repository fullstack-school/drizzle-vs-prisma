import { z } from 'zod';
import { badRequest } from './errors.ts';

const INT4_MAX = 2_147_483_647;

// PostgreSQL text cannot hold NUL characters.
const text = z
  .string()
  .trim()
  .min(1, 'must not be empty')
  .refine((value) => !value.includes('\0'), 'must not contain NUL characters');

const id = z.int().positive();
const amount = z.int().min(0).max(INT4_MAX);

/** A positive integer written in decimal digits, as in a URL. */
const idText = z.string().regex(/^\d+$/, 'must be a positive integer').transform(Number).pipe(id);

export const idParams = z.object({ id: idText });

export const productBody = z.object({ name: text, priceCents: amount, stock: amount });

export const customerBody = z.object({ name: text, email: z.email().max(254) });

export const orderBody = z.object({
  customerId: id,
  items: z
    .array(z.object({ productId: id, quantity: z.int().positive().max(INT4_MAX) }))
    .min(1, 'must have at least one item'),
});

export interface Cursor {
  createdAt: Date;
  id: number;
}

export function encodeCursor({ createdAt, id }: Cursor): string {
  return Buffer.from(`${createdAt.getTime()}.${id}`).toString('base64url');
}

const cursor = z.string().transform((value, ctx): Cursor => {
  const match = /^(\d{1,15})\.(\d{1,16})$/.exec(Buffer.from(value, 'base64url').toString());
  const position = { createdAt: new Date(Number(match?.[1])), id: Number(match?.[2]) };
  // Re-encoding rejects anything this server would not have issued.
  if (!match || !Number.isSafeInteger(position.id) || encodeCursor(position) !== value) {
    ctx.addIssue({ code: 'custom', message: 'is not a valid cursor' });
    return z.NEVER;
  }
  return position;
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

/** Parses client input, turning the first problem into a 400. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const path = issue?.path.join('.');
  throw badRequest(`${path ? `${path}: ` : ''}${issue?.message ?? 'Invalid input'}`);
}
