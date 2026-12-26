# Shop orders API

TypeScript on Node.js 24 (run directly, no build step), Express 5, PostgreSQL 18 and Prisma ORM 8.

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5433/prisma2
npm run migrate          # bring the database up to date
PORT=3000 npm start      # run the server
npm test                 # type-check, then test against a real PostgreSQL
```

`npm test` migrates and uses `DATABASE_URL`, or the local URL above if it is unset. The tests add
rows and leave them there, so don't point it at a database you care about.

## Changing the schema

Edit `prisma/contract.prisma` (Prisma 8's name for the schema), then:

```sh
npm run contract:emit                                          # regenerate contract.json and .d.ts
npm run migration:plan -- --name my_change --from <last migration directory>
npm run migrate
```

Commit the contract files and everything under `migrations/`.

## Behaviour worth knowing

- Placing an order locks its products, in id order, so concurrent orders cannot oversell or deadlock.
- An order may list a product twice; the lines are kept and their quantities are added for the stock check.
- Emails are compared exactly, so `A@x.com` and `a@x.com` are different customers.
- Prices, stock and quantities go up to 2,147,483,647.
