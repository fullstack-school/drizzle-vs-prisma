import { createApp } from './app.ts';
import { createPrisma } from './db.ts';

const { DATABASE_URL, PORT = '3000' } = process.env;
if (!DATABASE_URL) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

const prisma = createPrisma(DATABASE_URL);
const server = createApp(prisma).listen(Number(PORT), (error) => {
  if (error) {
    console.error(error);
    process.exit(1);
  }
  console.log(`Listening on port ${PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => void prisma.$disconnect());
  });
}
