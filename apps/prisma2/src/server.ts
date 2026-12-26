import { createApp } from "./app.ts";
import { createDb } from "./db.ts";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`${name} must be set`);
    process.exit(1);
  }
  return value;
}

const db = createDb(requireEnv("DATABASE_URL"));
const port = Number(requireEnv("PORT"));

const server = createApp(db).listen(port, (error) => {
  if (error) throw error;
  console.log(`Listening on port ${port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    // Let requests in progress finish, then release the database connections.
    server.close(() => void db.close());
  });
}
