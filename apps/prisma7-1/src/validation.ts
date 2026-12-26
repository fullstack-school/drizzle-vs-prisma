import { z } from "zod";
import { HttpError } from "./errors.ts";

const INT4_MAX = 2_147_483_647; // ids, prices and counts are Postgres integers

const id = z.int().min(1).max(INT4_MAX);
const count = z.int().min(0).max(INT4_MAX);
// Postgres text can't hold NUL characters.
const text = z
  .string()
  .trim()
  .min(1)
  .refine((s) => !s.includes("\0"), "must not contain NUL characters");
// Path and query parameters arrive as strings; accept plain digits only.
const digits = z.string().regex(/^\d+$/, "must be a whole number").transform(Number);

export const idParams = z.object({ id: digits.pipe(id) });

export const productBody = z.object({ name: text, priceCents: count, stock: count });

export const customerBody = z.object({ name: text, email: z.email().max(254) });

export const orderBody = z.object({
  customerId: id,
  items: z
    .array(z.object({ productId: id, quantity: z.int().min(1).max(INT4_MAX) }))
    .min(1),
});
export type OrderInput = z.infer<typeof orderBody>;

export interface Cursor {
  createdAt: Date;
  id: number;
}

/** A cursor is the sort key of the last order on the page: base64url("<ms>.<id>"). */
export const encodeCursor = ({ createdAt, id }: Cursor): string =>
  Buffer.from(`${createdAt.getTime()}.${id}`).toString("base64url");

const cursor = z.string().transform((value, ctx): Cursor => {
  const match = /^(\d{1,13})\.(\d{1,10})$/.exec(Buffer.from(value, "base64url").toString());
  const orderId = Number(match?.[2]);
  if (!match || !id.safeParse(orderId).success) {
    ctx.addIssue({ code: "custom", message: "is not a valid cursor" });
    return z.NEVER;
  }
  return { createdAt: new Date(Number(match[1])), id: orderId };
});

export const listQuery = z.object({
  customerId: digits.pipe(id).optional(),
  status: z.enum(["placed", "cancelled"]).optional(),
  limit: digits.pipe(z.int().min(1).max(100)).default(20),
  cursor: cursor.optional(),
});
export type ListQuery = z.infer<typeof listQuery>;

/** Parses untrusted input, or throws a 400 that says what is wrong with it. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
    .join("; ");
  throw new HttpError(400, message);
}
