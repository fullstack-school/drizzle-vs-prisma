import { createApp } from "./app.ts";
import { createDb, databaseUrl } from "./db.ts";

const db = createDb({ connectionString: databaseUrl() });
const port = Number(process.env.PORT || 3000);

const server = createApp(db).listen(port, (err) => {
  if (err) throw err;
  console.log(`Listening on port ${port}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => void db.$client.end());
  });
}
