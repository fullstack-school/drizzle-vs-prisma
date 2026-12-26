// Starts one app the way its prompt says: npm run migrate on an empty database, then npm start.
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import net from 'node:net';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { sqlProxy } from './proxy.ts';

export const root = join(import.meta.dirname, '..');
export const appNames = readdirSync(join(root, 'apps'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

const server = () => {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  return process.env.DATABASE_URL;
};

export async function freshDatabase(name: string): Promise<string> {
  const admin = new pg.Client(server());
  await admin.connect();
  await admin.query(`drop database if exists "${name}" with (force)`);
  await admin.query(`create database "${name}"`);
  await admin.end();
  const url = new URL(server());
  url.pathname = `/${name}`;
  return url.href;
}

export function migrate(name: string, databaseUrl: string): void {
  const run = spawnSync('npm', ['run', 'migrate'], {
    cwd: resolve(root, 'apps', name),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: 'utf8',
  });
  if (run.status !== 0)
    throw new Error(`${name}: npm run migrate failed\n${run.stdout}\n${run.stderr}`);
}

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((done) => s.listen(0, done));
  const { port } = s.address() as net.AddressInfo;
  await new Promise((done) => s.close(done));
  return port;
}

// biome-ignore lint/suspicious/noExplicitAny: the checks read whatever JSON an app answers with
export type Answer = { status: number; body: any };
export type App = {
  api: (method: string, path: string, body?: unknown) => Promise<Answer>;
  sql: () => string[];
  stop: () => void;
};

export async function startApp(name: string, databaseUrl?: string): Promise<App> {
  let url = databaseUrl;
  if (!url) {
    url = await freshDatabase(`check_${name.replaceAll('-', '_')}`);
    migrate(name, url);
  }
  const db = new URL(url);
  const proxy = await sqlProxy({ host: db.hostname, port: Number(db.port || 5432) });
  db.hostname = '127.0.0.1';
  db.port = String(proxy.port);
  const port = await freePort();
  const child = spawn('npm', ['start'], {
    cwd: resolve(root, 'apps', name),
    env: { ...process.env, DATABASE_URL: db.href, PORT: String(port) },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => {
    log += d;
  });
  child.stderr.on('data', (d) => {
    log += d;
  });
  const stop = () => {
    // npm start is a parent process: stop the whole group.
    if (child.pid && child.exitCode === null) process.kill(-child.pid, 'SIGKILL');
    proxy.close();
  };
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 20_000;
  while (
    !(await fetch(`${base}/health`).then(
      (r) => r.ok,
      () => false,
    ))
  ) {
    if (Date.now() > deadline || child.exitCode !== null) {
      stop();
      throw new Error(`${name} never answered GET /health\n${log}`);
    }
    await new Promise((done) => setTimeout(done, 25));
  }
  return {
    sql: proxy.take,
    stop,
    api: async (method, path, body) => {
      const res = await fetch(base + path, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      try {
        return { status: res.status, body: JSON.parse(text) };
      } catch {
        return { status: res.status, body: text };
      }
    },
  };
}
