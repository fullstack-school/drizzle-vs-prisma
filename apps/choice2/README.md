# Shop orders API

TypeScript on Node.js 24 (run directly, no build step), Express, PostgreSQL and Drizzle ORM.

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/choice2
npm run migrate
PORT=3000 npm start
```

- `npm test` runs the tests against `DATABASE_URL` (default: the URL above). It applies the
  migrations first, and removes only the rows it creates.
- `npm run typecheck` checks types.
- After editing `src/schema.ts`, `npm run generate` writes the new migration to `migrations/`.
