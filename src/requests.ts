// What each request costs in SQL statements, read off the wire.
import assert from 'node:assert/strict';
import type { Answer, App } from './app.ts';
import { customer, order, product } from './checks.ts';

// #region requests
// The list runs at 5 orders and at 50, and the new order with 3 products and with 10. A count that grows between
// the two is a query in a loop.
export async function sqlPerRequest(app: App): Promise<Record<string, string[]>> {
  const buyer = await customer(app);
  const ten: [unknown, number][] = [];
  for (let i = 0; i < 10; i++) ten.push([(await product(app, 1000)).id, 1]);
  const three = ten.slice(0, 3);
  for (let i = 0; i < 50; i++) await order(app, buyer.id, ...three);

  const sent: Record<string, string[]> = {};
  const count = async (label: string, status: number, request: () => Promise<Answer>) => {
    app.sql();
    const answer = await request();
    assert.equal(answer.status, status, label);
    sent[label] = app.sql();
    return answer.body;
  };
  const { id } = await count('place 3', 201, () => order(app, buyer.id, ...three));
  await count('place 10', 201, () => order(app, buyer.id, ...ten));
  await count('read', 200, () => app.api('GET', `/orders/${id}`));
  await count('list 5', 200, () => app.api('GET', '/orders?limit=5'));
  await count('list 50', 200, () => app.api('GET', '/orders?limit=50'));
  await count('cancel 3', 200, () => app.api('POST', `/orders/${id}/cancel`));
  await count('summary', 200, () => app.api('GET', `/customers/${buyer.id}/summary`));
  return sent;
}
// #endregion
