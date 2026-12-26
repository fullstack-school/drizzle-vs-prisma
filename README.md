# drizzle-vs-prisma

[![ci](https://github.com/fullstack-school/drizzle-vs-prisma/actions/workflows/ci.yml/badge.svg)](https://github.com/fullstack-school/drizzle-vs-prisma/actions/workflows/ci.yml) [![Node 24.11+](https://img.shields.io/badge/node-24.11%2B-2f6f4f)](https://nodejs.org) [![measure](https://github.com/fullstack-school/drizzle-vs-prisma/actions/workflows/measure.yml/badge.svg)](https://github.com/fullstack-school/drizzle-vs-prisma/actions/workflows/measure.yml) [![Open in Codespaces](https://img.shields.io/badge/open_in-Codespaces-24292f?logo=github&logoColor=white)](https://codespaces.new/fullstack-school/drizzle-vs-prisma)

One orders API built twelve times by Claude Code on Drizzle, Prisma 8 and Prisma 7, checked by tests the agent never saw, with every SQL statement counted.

<!-- run -->
```console
$ npm run -s score
           passed  place 3  place 10  read  list 5  list 50  cancel 3  summary
choice1     16/16        8         8     1       1        1         6        1
choice2     16/16        8         8     1       1        1         6        1
choice3     16/16        8         8     1       1        1         6        1
drizzle1    16/16        8         8     1       1        1         6        1
drizzle2    16/16        8         8     1       1        1         6        1
drizzle3    16/16        8         8     1       1        1         6        1
prisma1     16/16       10        17     1       1        1         8        2
prisma2     16/16       10        17     1       1        1         8        2
prisma3     16/16       10        17     1       1        1         9        2
prisma7-1   16/16       13        20     4       4        4        10        2
prisma7-2   16/16       13        20     4       4        4        10        2
prisma7-3   16/16       13        20     4       4        4        10        2
```

## What it shows

The article is [Drizzle vs Prisma 8 when Claude Code writes the queries](https://fullstack.school/drizzle-vs-prisma/).

- All twelve apps pass all 16 hidden checks. The columns after `passed` count the SQL statements each request sends.
- Told only "Prisma ORM", all three agents installed Prisma 8. Told to choose an ORM, all three picked Drizzle.
- Both Prisma versions send one `UPDATE` per product when an order is placed, so a 10-product order takes 17 or 20
  statements where the Drizzle apps take 8. No list has an N+1.

## Run it

```bash
git clone https://github.com/fullstack-school/drizzle-vs-prisma.git && cd drizzle-vs-prisma
npm install          # also installs each app from its own lockfile: about 3 GB
npm test             # every check against every app, on a throwaway embedded Postgres
npm run score        # the table above
npm run add-column   # one new column under each ORM, and the files its command writes
npm run runs         # turns, seconds and cost of each Claude Code run
npm run measure      # install size, start time and request time; writes results/measure.json
```

Set `DATABASE_URL` to use your own Postgres server.

## Use it in your project

`src/proxy.ts` works with any ORM: point `DATABASE_URL` at it and it records every statement your app sends. The
reader:

<!-- include: src/proxy.ts#reader -->
```ts
// Client messages are a type byte, a 4-byte length and a body. Q runs SQL as it is. P prepares a statement,
// B binds it to a portal, and E runs the portal, so each E counts once, with the SQL its P carried.
// Empty queries are skipped: Prisma 8 sends one now and then, and it isn't a statement.
export function statementReader(onStatement: (sql: string) => void) {
  const record = (sql: string) => sql.trim() && onStatement(sql);
  const prepared = new Map<string, string>();
  const portals = new Map<string, string>();
  let started = false;
  let buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 8 || (started && buffer.length >= 5)) {
      const head = started ? 1 : 0;
      const size = head + buffer.readUInt32BE(head);
      if (buffer.length < size) return;
      const type = started ? String.fromCharCode(buffer.readUInt8(0)) : '';
      const body = buffer.subarray(head + 4, size);
      buffer = buffer.subarray(size);
      if (!started) started = ![SSL_REQUEST, GSS_REQUEST].includes(body.readUInt32BE(0));
      else if (type === 'Q') record(cstring(body, 0));
      else if (type === 'P') prepared.set(cstring(body, 0), cstring(body, after(body, 0)));
      else if (type === 'B')
        portals.set(cstring(body, 0), prepared.get(cstring(body, after(body, 0))) ?? '?');
      else if (type === 'E') record(portals.get(cstring(body, 0)) ?? '?');
    }
  };
}
```

Then send the same request with a small list and a large one. If the count grows, there's a query in a loop.

## How it works

| File | What it does |
|---|---|
| `apps/` | The twelve APIs as Claude Code wrote them, from the prompt in `apps/PROMPT.md` |
| `src/checks.ts` | The 16 hidden checks, over HTTP |
| `src/proxy.ts` | The proxy between an app and Postgres that records SQL |
| `src/requests.ts` | The seven requests whose statements are counted |
| `src/measure.ts` | Install size, bundling and one timed start |
| `scripts/add-column.ts` | The same schema change under each ORM |
| `.github/workflows/measure.yml` | The timings the article quotes, on `ubuntu-24.04` |

## What the tests prove

- Each app passes the 16 checks, among them 20 simultaneous orders for a stock of 5 and 10 simultaneous cancels.
- Each app lists 50 orders with as many statements as it lists 5.
- The checks can fail: one app with its row lock removed oversells and is caught.
- The proxy counts plain, parameterized and prepared statements, reads messages split across packets and skips empty
  queries.

## Limits

- Three runs per prompt, one model and one spec. Another prompt will give other code.
- Prisma 8 was four days old when these ran, so the agents had to read its docs first.
- The statement counts describe the code these agents wrote, not the least each ORM could send.
- Request times are for one client on the same machine as Postgres. A network between them makes every extra
  statement cost more.

MIT licence. Questions and corrections: [open an issue](https://github.com/fullstack-school/drizzle-vs-prisma/issues).
