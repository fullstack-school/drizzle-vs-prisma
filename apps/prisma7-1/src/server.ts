import { createApp } from "./app.ts";
import { createDb } from "./db.ts";

const { DATABASE_URL, PORT = "3000" } = process.env;
if (!DATABASE_URL) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}

const db = createDb(DATABASE_URL);
const server = createApp(db).listen(Number(PORT), (err) => {
  if (err) {
    console.error(err);
    process.exit(1);
  }
  console.log(`Listening on port ${PORT}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    // Finish the requests in flight, then let the process exit.
    server.close(() => void db.$disconnect());
  });
}
