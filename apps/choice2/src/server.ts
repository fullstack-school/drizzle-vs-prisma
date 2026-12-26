import { createApp } from './app.ts';
import { connect } from './db.ts';

const port = Number(process.env.PORT || 3000);
const db = connect();

const server = createApp(db).listen(port, (err) => {
  if (err) throw err;
  console.log(`Listening on port ${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => void db.$client.end());
  });
}
