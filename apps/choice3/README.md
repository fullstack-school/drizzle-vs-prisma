# Shop orders API

TypeScript on Node.js 24 (run directly, no build step), Express 5, PostgreSQL and Drizzle ORM.

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/choice3
npm run migrate          # bring the database up to date
PORT=3000 npm start      # PORT defaults to 3000
npm test                 # needs Postgres; uses DATABASE_URL, or the URL above if unset
npm run typecheck
```

The tests create a temporary schema in the database, migrate it, and drop it at the end. Existing
data is not touched.

## Changing the database schema

Edit `src/schema.ts`, then run `npm run generate -- --name what_changed`. Drizzle writes foreign keys
as `REFERENCES "public"."table"`: remove the `"public".` from the new file in `migrations/`, or the
tests, which use another schema, will fail.

## Behaviour worth knowing

- Emails that differ only in case count as the same email. They are stored as given.
- An order may list a product on several lines; stock is checked against their sum.
- Ids that are not positive integers are a 400. Well-formed ids that don't exist are a 404, except in
  the `customerId` filter of `GET /orders`, which gives an empty list.
- `priceCents` and `stock` go up to 2147483647.
