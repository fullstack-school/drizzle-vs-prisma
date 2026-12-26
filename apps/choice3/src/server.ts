import { createApp } from './app.ts';
import { connect, databaseUrl } from './db.ts';

const db = connect({ connectionString: databaseUrl() });
const port = Number(process.env.PORT || 3000);

const server = createApp(db).listen(port, (err) => {
  if (err) throw err;
  console.log(`Listening on port ${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    // Let requests in progress finish before closing the database pool.
    server.close(() => void db.$client.end());
  });
}
