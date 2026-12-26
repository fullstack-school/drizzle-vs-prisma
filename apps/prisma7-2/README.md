# Shop orders API

TypeScript on Node.js 24 (run directly, no build step), Express 5, PostgreSQL, Prisma ORM 7.

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/prisma7_2
npm run migrate          # apply migrations
PORT=3000 npm start      # PORT defaults to 3000
npm test                 # type-check, then test against Postgres
```

`npm test` uses `DATABASE_URL` (default: the URL above). It creates a temporary schema in
that database and drops it afterwards, so existing data is not touched.

## Behaviour worth knowing

- Ids, prices, stock and quantities are 32-bit integers; anything outside that range is a 400.
- A product may appear in several items of one order; the combined quantity is checked against stock.
- Emails are stored and compared exactly as sent (case-sensitive).
- `nextCursor` is opaque; pass it back unchanged with the same filters.

## Changing the schema

Edit `prisma/schema.prisma`, then `npx prisma migrate dev --name <change>`. This creates a
temporary shadow database, so the Postgres user needs permission to do so.
