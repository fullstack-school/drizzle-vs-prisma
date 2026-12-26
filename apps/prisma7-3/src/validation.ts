import { z } from "zod";
import { HttpError } from "./errors.ts";
import { OrderStatus } from "./generated/prisma/enums.ts";

export const INT4_MAX = 2_147_483_647;

// An id too big for the column is well formed but cannot exist. Map it to 0,
// which is never assigned, so it gets the usual "not found" handling.
const toColumnId = (id: number) => (id > INT4_MAX ? 0 : id);

const bodyId = z.int().positive().transform(toColumnId);
const textId = z
  .string()
  .regex(/^\d{1,15}$/, "must be a positive integer")
  .transform(Number)
  .refine((id) => id > 0, "must be a positive integer")
  .transform(toColumnId);

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !s.includes("\0"), "must not contain null characters");

const cursor = z.string().transform((value, ctx) => {
  const match = /^(\d{1,15})_(\d{1,10})$/.exec(Buffer.from(value, "base64url").toString());
  const id = Number(match?.[2]);
  if (!match || id > INT4_MAX) {
    ctx.addIssue({ code: "custom", message: "is not a valid cursor" });
    return z.NEVER;
  }
  return { createdAt: new Date(Number(match[1])), id };
});

export function encodeCursor(order: { createdAt: Date; id: number }): string {
  return Buffer.from(`${order.createdAt.getTime()}_${order.id}`).toString("base64url");
}

export const idParams = z.object({ id: textId });

export const productBody = z.object({
  name: text(200),
  priceCents: z.int().min(0).max(INT4_MAX),
  stock: z.int().min(0).max(INT4_MAX),
});

export const customerBody = z.object({
  name: text(200),
  email: z.string().trim().max(254).pipe(z.email()),
});

export const orderBody = z.object({
  customerId: bodyId,
  items: z
    .array(z.object({ productId: bodyId, quantity: z.int().min(1).max(INT4_MAX) }))
    .min(1),
});
export type OrderInput = z.infer<typeof orderBody>;

export const orderListQuery = z.object({
  customerId: textId.optional(),
  status: z.enum(OrderStatus).optional(),
  limit: z
    .string()
    .regex(/^\d{1,3}$/, "must be an integer from 1 to 100")
    .transform(Number)
    .pipe(z.int().min(1).max(100))
    .default(20),
  cursor: cursor.optional(),
});
export type OrderListInput = z.infer<typeof orderListQuery>;

export function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const message = result.error.issues
    .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
    .join("; ");
  throw new HttpError(400, message);
}
