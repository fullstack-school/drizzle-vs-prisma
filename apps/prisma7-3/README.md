# Shop orders API

TypeScript on Node.js 24 (run directly, no build step), Express, PostgreSQL, Prisma ORM 7.

```sh
npm install                       # also generates the Prisma client
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/prisma7_3 PORT=3000
npm run migrate
npm start
```

`npm test` runs against the database in `DATABASE_URL` (the one above by default).
Each test file migrates its own temporary Postgres schema and drops it afterwards,
so existing data is left alone. `npm run typecheck` checks the types.

After changing `prisma/schema.prisma`, run `npx prisma migrate dev --name <change>`
and `npm run generate`.

## Behaviour worth knowing

- An id that isn't a positive integer is a 400; a well-formed id that doesn't exist is a 404.
- Emails are compared exactly, so `A@x.com` and `a@x.com` are different customers.
- A product may appear in several items of one order; the quantities are added up for the stock check.
- An order whose total exceeds 2^53 - 1 cents, the largest integer JSON clients can rely on, is a 400.
