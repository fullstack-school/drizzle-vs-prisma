import { createApp } from "./app.ts";
import { createPrisma } from "./db.ts";

const { DATABASE_URL, PORT } = process.env;
if (!DATABASE_URL || !PORT) {
  console.error("DATABASE_URL and PORT must be set");
  process.exit(1);
}

const prisma = createPrisma(DATABASE_URL);
const server = createApp(prisma).listen(Number(PORT), (err) => {
  if (err) throw err;
  console.log(`Listening on port ${PORT}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => void prisma.$disconnect());
  });
}
