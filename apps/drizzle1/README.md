# Shop orders API

TypeScript on Node.js 24 (run directly, no build step), Express, PostgreSQL and Drizzle ORM.

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/drizzle1
npm run migrate
PORT=3000 npm start
```

- `npm test` runs the tests against `DATABASE_URL`, or the URL above if it is unset. It applies the
  migrations first, and deletes only the rows it created.
- `npm run typecheck` checks the types.
- After changing `src/schema.ts`, `npm run generate` writes a new migration to `drizzle/`.
