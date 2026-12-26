# Shop API

TypeScript on Node.js 24 (run directly, no build step), Express 5, PostgreSQL and Prisma ORM 8.

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/prisma1
npm run migrate          # bring the database up to date
PORT=3000 npm start      # PORT defaults to 3000
npm test                 # migrates, then tests against a real Postgres
npm run typecheck
```

Tests use `DATABASE_URL` if it is set, otherwise the URL in `.env.test`. They delete only the rows they create.

## Changing the schema

1. Edit `prisma/contract.prisma`.
2. `npm run contract:emit` regenerates `contract.json` and `contract.d.ts`.
3. `npx prisma migration plan --name <name>` writes a migration to `migrations/app/`. Review it.
4. `npm run migrate`, then commit all of it, including `migrations/app/refs/db.json`.

## Behaviour worth knowing

- Placing an order locks its products in id order, so concurrent orders cannot oversell or deadlock.
- A product may appear on several lines of an order; the lines are kept and their quantities count together.
- `priceCents` and `stock` go up to 2147483647.
- Emails are compared exactly, including case.
