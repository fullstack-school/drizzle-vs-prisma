import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // Read directly instead of with env(), which throws when the variable is
  // unset: `prisma generate` runs on install and needs no database.
  datasource: { url: process.env.DATABASE_URL ?? "" },
});
