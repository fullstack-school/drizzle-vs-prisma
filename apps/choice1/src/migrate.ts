import { join } from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb, databaseUrl } from "./db.ts";

const db = createDb({ connectionString: databaseUrl(), max: 1 });
try {
  await migrate(db, { migrationsFolder: join(import.meta.dirname, "../migrations") });
  console.log("Database is up to date");
} finally {
  await db.$client.end();
}
