import { z } from "zod";
import { badRequest } from "./errors.ts";

const INT4_MAX = 2_147_483_647; // the largest value the integer columns hold

// PostgreSQL text cannot store NUL characters.
const name = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !value.includes("\0"), "must not contain NUL characters");
const count = z.int().min(0).max(INT4_MAX);
const id = z.int().positive();
const idText = z.string().regex(/^\d+$/, "must be a positive integer").transform(Number).pipe(id);

export const idParams = z.object({ id: idText });

export const newProduct = z.object({ name, priceCents: count, stock: count });

export const newCustomer = z.object({ name, email: z.email().max(254) });

export const newOrder = z.object({
  customerId: id,
  items: z.array(z.object({ productId: id, quantity: count.min(1) })).min(1),
});
export type NewOrder = z.infer<typeof newOrder>;

/** A cursor is the sort key of the last order on a page: "<createdAt ms>.<id>" in base64url. */
export type Cursor = { createdAt: Date; id: number };

export function encodeCursor({ createdAt, id }: Cursor): string {
  return Buffer.from(`${createdAt.getTime()}.${id}`).toString("base64url");
}

const cursor = z.string().transform((text, ctx): Cursor => {
  const match = /^(\d{1,13})\.(\d{1,16})$/.exec(Buffer.from(text, "base64url").toString());
  const parsed = { createdAt: new Date(Number(match?.[1])), id: Number(match?.[2]) };
  if (!match || !Number.isSafeInteger(parsed.id)) {
    ctx.addIssue({ code: "custom", message: "is not a valid cursor" });
    return z.NEVER;
  }
  return parsed;
});

export const orderListQuery = z.object({
  customerId: idText.optional(),
  status: z.enum(["placed", "cancelled"]).optional(),
  limit: z
    .string()
    .regex(/^\d+$/, "must be an integer")
    .transform(Number)
    .pipe(z.int().min(1).max(100))
    .default(20),
  cursor: cursor.optional(),
});
export type OrderListQuery = z.infer<typeof orderListQuery>;

/** Returns the parsed input, or throws a 400 that names the first problem. */
export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const path = issue?.path.join(".");
  throw badRequest(path ? `${path}: ${issue?.message}` : "a JSON object is required");
}
