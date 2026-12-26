// Every app an agent built, against the checks it never saw.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { type App, appNames, startApp } from '../src/app.ts';
import { checks } from '../src/checks.ts';
import { sqlPerRequest } from '../src/requests.ts';

describe('the apps', { concurrency: 3 }, () => {
  for (const name of appNames) {
    describe(name, () => {
      let app: App;
      before(async () => {
        app = await startApp(name);
      });
      after(() => app?.stop());
      for (const check of checks) test(check.name, () => check.run(app));
      test('listing 50 orders takes as many statements as listing 5', async () => {
        const sql = await sqlPerRequest(app);
        assert.equal(sql['list 50']?.length, sql['list 5']?.length);
      });
    });
  }
});
