import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';

export function createPrisma(databaseUrl: string): PrismaClient {
  // The Prisma CLI honours ?schema= in the URL; the pg adapter needs it passed explicitly.
  const schema = new URL(databaseUrl).searchParams.get('schema') ?? undefined;
  const adapter = new PrismaPg(
    {
      connectionString: databaseUrl,
      // The adapter drops the UTC offset from timestamptz values, so sessions must be in UTC.
      options: '-c timezone=UTC',
    },
    { schema },
  );
  return new PrismaClient({
    adapter,
    // Orders for the same product queue on its row lock; allow for that under load.
    transactionOptions: { maxWait: 10_000, timeout: 20_000 },
  });
}

export type { PrismaClient };
