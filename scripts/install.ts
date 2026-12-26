// Each app keeps the package.json and lockfile its agent wrote; install each one as it is, three at a time.
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { appNames, root } from '../src/app.ts';

const run = promisify(execFile);
const queue = [...appNames];
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let name = queue.shift(); name; name = queue.shift())
      await run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: join(root, 'apps', name) });
  }),
);
console.log(`installed ${appNames.length} apps`);
