import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.ts";

export type Db = PrismaClient;

export function createDb(databaseUrl: string): Db {
  // The Prisma CLI honours ?schema= in the URL but the pg driver ignores it, so
  // pass it on: the server must query the schema that was migrated.
  const schema = new URL(databaseUrl).searchParams.get("schema") ?? undefined;
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }, { schema }),
    // Orders for the same product queue on its row lock; the defaults (2s to get
    // a connection, 5s to finish) would turn a burst of them into errors.
    transactionOptions: { maxWait: 10_000, timeout: 15_000 },
  });
}
