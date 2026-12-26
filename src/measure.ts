// Install size, start time and request time for one app, measured the same way for every ORM.
import { execFile, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { root } from './app.ts';

const run = promisify(execFile);
export const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] as number;

// What a server image would hold: the app's own lockfile, without its dev dependencies. Both Prisma versions run
// migrations with the prisma package, so it can also be measured with that one removed.
export async function installSize(name: string, without?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'install-'));
  const npm = (...args: string[]) => run('npm', [...args, '--no-audit', '--no-fund'], { cwd: dir });
  try {
    for (const file of ['package.json', 'package-lock.json', '.npmrc']) {
      const from = join(root, 'apps', name, file);
      if (existsSync(from)) cpSync(from, join(dir, file));
    }
    if (without) await npm('uninstall', without, '--package-lock-only', '--ignore-scripts');
    await npm('ci', '--omit=dev', '--ignore-scripts');
    const du = await run('du', ['-sk', 'node_modules'], { cwd: dir });
    return Math.round(Number.parseInt(du.stdout, 10) / 1024);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// One minified file per app, as a serverless deploy would ship it.
export async function bundle(name: string) {
  const result = await build({
    entryPoints: [join(root, 'apps', name, 'src/server.ts')],
    outfile: join(root, 'apps', name, '.bundle/server.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    minify: true,
    metafile: true,
    logLevel: 'error',
    banner: {
      js: "import{createRequire as __cr}from'node:module';const require=__cr(import.meta.url);",
    },
  });
  const bytes = Object.values(result.metafile.outputs)[0]?.bytes ?? 0;
  return { kb: Math.round(bytes / 1024), files: Object.keys(result.metafile.inputs).length };
}

// #region startup
// From spawning the app's own start command to its first answer that needed a query. No npm in between.
export async function startOnce(name: string, databaseUrl: string, bundled = false) {
  const cwd = join(root, 'apps', name);
  const { scripts } = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  const command = bundled ? 'node .bundle/server.mjs' : scripts.start;
  const port = await freePort();
  const began = performance.now();
  const child = spawn('sh', ['-c', `exec ${command}`], {
    cwd,
    env: {
      ...process.env,
      PATH: `${join(cwd, 'node_modules/.bin')}:${process.env.PATH}`,
      DATABASE_URL: databaseUrl,
      PORT: String(port),
    },
    detached: true,
    stdio: 'ignore',
  });
  const url = `http://127.0.0.1:${port}`;
  const stop = () => child.pid && child.exitCode === null && process.kill(-child.pid, 'SIGKILL');
  while (!(await listening(port))) {
    if (performance.now() - began > 20_000 || child.exitCode !== null) {
      stop();
      throw new Error(`${name} did not start`);
    }
    await new Promise((done) => setTimeout(done, 2));
  }
  const listeningMs = performance.now() - began;
  const first = await fetch(`${url}/orders?limit=1`);
  await first.arrayBuffer();
  if (first.status !== 200) throw new Error(`${name}: first query answered ${first.status}`);
  return { listeningMs, firstQueryMs: performance.now() - began, url, stop };
}
// #endregion

function listening(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      done(true);
    });
    socket.once('error', () => done(false));
  });
}

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((done) => s.listen(0, done));
  const { port } = s.address() as net.AddressInfo;
  await new Promise((done) => s.close(done));
  return port;
}
