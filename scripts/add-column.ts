// Adds one nullable column to orders under each ORM and prints every file its own command writes: npm run add-column
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshDatabase, migrate, root } from '../src/app.ts';
import { globalSetup, globalTeardown } from '../src/postgres.ts';

await globalSetup();

// #region changes
const changes = [
  {
    app: 'drizzle1',
    schema: 'src/schema.ts',
    before: '    status: orderStatus()',
    column: '    note: text(),\n',
    commands: ['npx drizzle-kit generate --name add_note'],
  },
  {
    app: 'prisma1',
    schema: 'prisma/contract.prisma',
    before: '  items      OrderItem[]',
    column: '  note       String?\n',
    commands: ['npx prisma contract emit', 'npx prisma migration plan --name add_note'],
  },
  {
    app: 'prisma7-1',
    schema: 'prisma/schema.prisma',
    before: '  totalCents BigInt',
    column: '  note       String?\n',
    commands: ['npx prisma migrate dev --name add_note'],
  },
];
// #endregion

for (const { app, schema, before, column, commands } of changes) {
  const from = join(root, 'apps', app);
  const dir = mkdtempSync(join(tmpdir(), 'column-'));
  try {
    const databaseUrl = await freshDatabase(`column_${app.replaceAll('-', '_')}`);
    migrate(app, databaseUrl);
    cpSync(from, dir, {
      recursive: true,
      filter: (path) => !/\/(node_modules|\.bundle)$/.test(path),
    });
    symlinkSync(join(from, 'node_modules'), join(dir, 'node_modules'));
    appendFileSync(join(dir, '.gitignore'), '\nnode_modules\n');
    const env = { ...process.env, DATABASE_URL: databaseUrl };
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@x', ...args], {
        cwd: dir,
        encoding: 'utf8',
      });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'before');
    const text = readFileSync(join(dir, schema), 'utf8');
    if (!text.includes(before)) throw new Error(`${app}: ${schema} has no "${before}"`);
    writeFileSync(join(dir, schema), text.replace(before, column + before));
    for (const command of commands)
      execFileSync('sh', ['-c', command], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    git('add', '-A');
    console.log(`\n${app}`);
    for (const command of commands) console.log(`       $ ${command}`);
    for (const line of git('diff', '--cached', '--numstat').trim().split('\n')) {
      const [added, removed, file] = line.split('\t');
      const short = file?.replace(/[0-9a-f]{64}/, '<hash>').replace(/\d{8}T?\d{4,6}_/, '<time>_');
      console.log(`${`+${added}`.padStart(6)} ${`-${removed}`.padStart(3)}  ${short}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
await globalTeardown();
