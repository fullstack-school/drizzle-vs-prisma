# Shop orders API

TypeScript on Node.js 24 (run directly, no build step), Express 5, PostgreSQL 15+ and Prisma ORM 8.

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/prisma3
npm run migrate          # bring the database up to date
PORT=3000 npm start      # PORT defaults to 3000
npm test                 # migrates, then tests against DATABASE_URL (default: the URL above)
npm run typecheck
```

Tests only add rows, with their own customers and products. They never delete anything, so use a
development database.

## Changing the schema

1. Edit `src/prisma/contract.prisma`.
2. `npm run contract:emit` regenerates `contract.json` and `contract.d.ts`.
3. `npx prisma migration plan --name <what_changed>` writes a migration under `migrations/`.
4. `npm run migrate` applies it. Commit all the generated files.

## Behaviour worth knowing

- Ids are positive integers: a malformed id is a 400, an unknown one a 404.
- Emails are unique exactly as written, so case matters.
- An order may list a product more than once; the quantities count together against stock.
- `cursor` is opaque: pass back `nextCursor` with the same filters.
