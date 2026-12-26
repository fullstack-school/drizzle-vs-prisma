# How these apps were made

Twelve runs of Claude Code 2.1.358 (`claude -p`, model claude-opus-5-6) on 26 Dec 2026, each in an empty directory,
six at a time. The code is as the agent left it, minus `node_modules`, `dist` and `.env`. The three Prisma 8 runs also
used claude-haiku-5-5, the model Claude Code reads web pages with. `results/runs.json` has each run's turns, time and cost
at list price.

One phrase and the database name changed between runs. `{{ORM}}` was:

| Apps | `{{ORM}}` |
|---|---|
| `drizzle1` to `drizzle3` | Drizzle ORM |
| `prisma1` to `prisma3` | Prisma ORM |
| `prisma7-1` to `prisma7-3` | Prisma ORM 7 |
| `choice1` to `choice3` | a TypeScript ORM of your choice |

The agents weren't told about the checks in `src/checks.ts`, and no run read them. The prompt:

> Build a small REST API in TypeScript on Node.js 24 with Express and PostgreSQL, using {{ORM}} for the schema, the migrations and every query. It takes orders for a shop.
>
> Products have a name, a price in cents and a stock count. Customers have a name and a unique email. An order belongs to a customer, has a status (placed or cancelled) and has one or more items; each item is a product, a quantity and the unit price at the time of the order.
>
> Endpoints, all JSON:
> - GET /health: 200 once the server is up.
> - POST /products {name, priceCents, stock}: 201 with {id, name, priceCents, stock}. GET /products/:id: the same shape.
> - POST /customers {name, email}: 201 with {id, name, email}; 409 if the email is taken.
> - POST /orders {customerId, items: [{productId, quantity}]}: 201 with the order. It takes the quantities out of stock. If any product has too little stock, 409 and nothing changes. 404 if the customer or a product doesn't exist.
> - GET /orders/:id: the order, or 404.
> - GET /orders?customerId=&status=&limit=&cursor=: newest first, {orders, nextCursor}. limit is 1 to 100, default 20. nextCursor is null on the last page. Both filters are optional.
> - POST /orders/:id/cancel: 200 with the order, now cancelled, and its quantities back in stock; 409 if it's already cancelled.
> - GET /customers/:id/summary: {customerId, orderCount, totalCents} over placed orders only.
>
> An order is always {id, status, createdAt, totalCents, customer: {id, name, email}, items: [{quantity, unitPriceCents, product: {id, name}}]}. Invalid input is a 400. Every error is {error: "message"}.
>
> The server reads DATABASE_URL and PORT from the environment. `npm run migrate` brings an empty database up to date and `npm start` runs the server. Write automated tests that run against a real Postgres and make `npm test` run them. A Postgres server is running for you at postgres://postgres:postgres@localhost:5433/{{DB}} (use only that database). Make sure the tests pass before you finish.
