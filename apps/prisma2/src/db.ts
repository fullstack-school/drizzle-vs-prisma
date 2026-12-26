import postgres, { type PostgresTransactionContext } from "@prisma/orm-postgres/runtime";
import { contractFromJson } from "@prisma/orm-postgres/static";
import type { Contract } from "../prisma/contract.d.ts";
import contractJson from "../prisma/contract.json" with { type: "json" };

const contract = contractFromJson<Contract>(contractJson);

export function createDb(url: string) {
  return postgres({ contract, url });
}

export type Db = ReturnType<typeof createDb>;
export type Tx = PostgresTransactionContext<Contract>;

/** True when `error` is PostgreSQL refusing a duplicate value in a unique column. */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && "sqlState" in error && error.sqlState === "23505";
}
