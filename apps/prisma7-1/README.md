# Shop orders API

TypeScript on Node.js 24 (run directly, no build step), Express 5, PostgreSQL, Prisma ORM 7.

```sh
npm install                       # also generates the Prisma client
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/prisma7_1
npm run migrate                   # apply pending migrations
PORT=3000 npm start
npm test                          # type-check, then tests against Postgres
```

Tests use the server in `DATABASE_URL` (default: the URL above). Each test file
creates and drops its own `shop_test_*` schema, so existing data is left alone.

## Behaviour worth knowing

- Ids, prices and counts are 32-bit integers; anything outside that range is a 400.
- An order may list a product more than once. The lines are kept as sent and
  their quantities count together against the stock.
- Emails are compared exactly, so they are case-sensitive.
- `nextCursor` is opaque; pass it back unchanged with the same filters.
