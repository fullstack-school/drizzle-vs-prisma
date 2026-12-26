import { defineConfig as ormConfig } from '@prisma/orm-postgres/config';
import { definePrismaConfig } from 'prisma/config';

const connection = process.env['DATABASE_URL'];

export default definePrismaConfig({
  orm: ormConfig({
    contract: './prisma/contract.prisma',
    // Emitting the contract and planning migrations need no database.
    ...(connection ? { db: { connection } } : {}),
  }),
});
