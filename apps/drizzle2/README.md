# Shop orders API

TypeScript on Node.js 24 (run directly, no build step), Express, PostgreSQL and Drizzle ORM.

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/drizzle2
npm run migrate          # apply the migrations in drizzle/
PORT=3000 npm start      # PORT defaults to 3000
npm test                 # type-check, then run the tests against Postgres
```

`npm test` uses `DATABASE_URL`, falling back to the URL above. It applies the migrations and
removes only the rows it created.

After editing `src/schema.ts`, run `npm run generate` to write a new migration.
