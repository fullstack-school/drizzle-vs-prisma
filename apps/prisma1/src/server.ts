import { db } from '../prisma/db.ts';
import { app } from './app.ts';

const server = app.listen(Number(process.env['PORT'] ?? 3000), (error) => {
  if (error) throw error;
  console.log('Listening on', server.address());
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => void db.close());
  });
}
