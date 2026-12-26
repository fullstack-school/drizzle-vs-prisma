import { defineConfig as ormConfig } from "@prisma/orm-postgres/config";
import { definePrismaConfig } from "prisma/config";

const connection = process.env["DATABASE_URL"];

export default definePrismaConfig({
  orm: ormConfig({
    contract: "./prisma/contract.prisma",
    // Only the commands that touch a database need the URL; `contract emit` does not.
    ...(connection ? { db: { connection } } : {}),
  }),
  skills: { check: false },
});
