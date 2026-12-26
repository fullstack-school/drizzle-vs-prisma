# Shop orders API

Express 5 and Drizzle ORM on PostgreSQL. Node.js 24 runs the TypeScript directly, so there is no build step.

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/choice1
npm run migrate          # bring the database up to date
PORT=3000 npm start      # PORT defaults to 3000
npm test                 # type-check, then test against Postgres
```

The tests use `DATABASE_URL`, or the URL above if it is unset. They work in a temporary
schema that they drop afterwards, so existing data is untouched.

To change the database, edit `src/schema.ts` and run `npm run db:generate` to write a migration.
