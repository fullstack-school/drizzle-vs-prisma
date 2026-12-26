import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.ts";

export function createPrisma(databaseUrl: string): PrismaClient {
  // The Prisma CLI takes the Postgres schema from ?schema= in the URL, but the
  // pg driver ignores it, so pass it on to keep both on the same tables.
  const schema = new URL(databaseUrl).searchParams.get("schema") ?? undefined;
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }, { schema }),
    // Orders for the same product queue on its row lock; the defaults (2s to get
    // a connection, 5s to finish) would turn a busy moment into 500s.
    transactionOptions: { maxWait: 10_000, timeout: 15_000 },
  });
}
