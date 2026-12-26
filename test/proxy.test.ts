// The counter has to be right before its counts mean anything.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { sqlProxy, statementReader } from '../src/proxy.ts';

const target = new URL(process.env.DATABASE_URL ?? '');
const proxied = async (use: (client: pg.Client, take: () => string[]) => Promise<void>) => {
  const proxy = await sqlProxy({ host: target.hostname, port: Number(target.port || 5432) });
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String(proxy.port);
  const client = new pg.Client(url.href);
  await client.connect();
  try {
    await use(client, proxy.take);
  } finally {
    await client.end();
    proxy.close();
  }
};

test('a plain query and a query with parameters count once each', () =>
  proxied(async (client, take) => {
    take();
    await client.query('select 1');
    await client.query('select $1::int', [2]);
    assert.deepEqual(take(), ['select 1', 'select $1::int']);
  }));

test('an empty query is not counted', () =>
  proxied(async (client, take) => {
    take();
    await client.query('');
    assert.deepEqual(take(), []);
  }));

test('a named prepared statement counts every time it runs, not only when it is prepared', () =>
  proxied(async (client, take) => {
    take();
    for (const id of [1, 2, 3])
      await client.query({ name: 'one', text: 'select $1::int', values: [id] });
    assert.deepEqual(take(), Array(3).fill('select $1::int'));
  }));

test('a message split across packets is read once it is whole', () => {
  const seen: string[] = [];
  const read = statementReader((sql) => seen.push(sql));
  const startup = Buffer.from([0, 0, 0, 8, 0, 3, 0, 0]);
  const query = Buffer.from('Q\0\0\0\rselect 1\0', 'latin1');
  for (const byte of Buffer.concat([startup, query])) read(Buffer.from([byte]));
  assert.deepEqual(seen, ['select 1']);
});
