import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import type { Contract } from './contract.d.ts';
import contractJson from './contract.json' with { type: 'json' };

const url = process.env['DATABASE_URL'];
if (!url) throw new Error('DATABASE_URL is not set');

export const db = postgres({ contract: contractFromJson<Contract>(contractJson), url });

/** The part of the client that is also available inside a transaction. */
export type Queryable = Pick<typeof db, 'orm'>;
