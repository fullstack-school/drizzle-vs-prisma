import { app } from './app.ts';
import { db } from './prisma/db.ts';

const port = Number(process.env['PORT'] || 3000);

const server = app.listen(port, (error) => {
  if (error) throw error;
  console.log(`Listening on port ${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => void db.close());
  });
}
