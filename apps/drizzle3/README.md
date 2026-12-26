# Shop orders API

Express + PostgreSQL + Drizzle ORM, on Node.js 24 (which runs the TypeScript directly; there is no build step).

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/drizzle3
npm run migrate          # bring the database up to date
PORT=3000 npm start      # PORT defaults to 3000
npm test                 # type-check, then test against a real Postgres
```

`npm test` uses `DATABASE_URL`, or the URL above if it is unset. It applies the migrations and deletes only the rows it created.

To change the schema, edit `src/schema.ts`, run `npm run generate`, and commit the new file in `drizzle/`.

## Behaviour worth knowing

- An order may list the same product twice. The lines stay separate; the stock check uses their sum.
- Emails are unique exactly as written, so case matters.
- Prices, stock and quantities are capped at 2,147,483,647; names at 255 characters.
- `createdAt`, then `id`, decides what is newest. Treat `nextCursor` as opaque.
