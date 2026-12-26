import { createApp } from './app.ts';
import { connect, requireEnv } from './db.ts';

const port = Number(requireEnv('PORT'));
const { pool, db } = connect(requireEnv('DATABASE_URL'));

const server = createApp(db).listen(port, (err) => {
  if (err) throw err;
  console.log(`Listening on port ${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => void pool.end());
  });
}
