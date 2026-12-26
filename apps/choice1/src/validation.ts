import { z } from "zod";
import { HttpError } from "./errors.ts";
import { orderStatus } from "./schema.ts";

const INT32_MAX = 2_147_483_647;

const id = z.int().positive();
const int32 = z.int().max(INT32_MAX);
const idParam = z
  .string()
  .regex(/^\d+$/, "must be a positive integer")
  .transform(Number)
  .pipe(id);
const name = z
  .string()
  .trim()
  .min(1, "must not be empty")
  // Postgres text cannot hold NUL.
  .refine((s) => !s.includes("\0"), "must not contain null characters");

export const idParams = z.object({ id: idParam });

export const newProduct = z.object({
  name,
  priceCents: int32.nonnegative(),
  stock: int32.nonnegative(),
});

export const newCustomer = z.object({
  name,
  email: z.string().trim().max(254).pipe(z.email("must be a valid email address")),
});

export const newOrder = z.object({
  customerId: id,
  items: z.array(z.object({ productId: id, quantity: int32.positive() })).min(1),
});

export type Cursor = { createdAt: Date; id: number };

export function encodeCursor({ createdAt, id }: Cursor): string {
  return Buffer.from(`${createdAt.getTime()}.${id}`).toString("base64url");
}

const cursor = z.string().transform((value, ctx): Cursor => {
  const match = /^(\d{1,14})\.(\d{1,16})$/.exec(Buffer.from(value, "base64url").toString());
  const lastId = Number(match?.[2]);
  if (!match || !Number.isSafeInteger(lastId)) {
    ctx.addIssue({ code: "custom", message: "is not valid" });
    return z.NEVER;
  }
  return { createdAt: new Date(Number(match[1])), id: lastId };
});

export const orderQuery = z.object({
  customerId: idParam.optional(),
  status: z.enum(orderStatus.enumValues).optional(),
  limit: z
    .string()
    .regex(/^\d+$/, "must be an integer from 1 to 100")
    .transform(Number)
    .pipe(z.int().min(1).max(100))
    .default(20),
  cursor: cursor.optional(),
});

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
    .join("; ");
  throw new HttpError(400, message);
}
