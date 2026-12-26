import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // Read directly rather than with env(), which throws when the variable is
  // unset and would break `prisma generate` during `npm install`.
  datasource: { url: process.env.DATABASE_URL ?? "" },
});
