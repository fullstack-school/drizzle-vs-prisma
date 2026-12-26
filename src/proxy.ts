// A TCP proxy between an app and Postgres that records every statement the app sends, whatever ORM it uses.
import net from 'node:net';

const SSL_REQUEST = 80877103;
const GSS_REQUEST = 80877104;
const cstring = (body: Buffer, from: number) => body.toString('utf8', from, body.indexOf(0, from));
const after = (body: Buffer, from: number) => body.indexOf(0, from) + 1;

// #region reader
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
// #endregion

export async function sqlProxy(target: { host: string; port: number }) {
  const statements: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const upstream = net.connect(target.port, target.host);
    const read = statementReader((sql) => statements.push(sql));
    client.on('data', (chunk) => {
      read(chunk as Buffer);
      upstream.write(chunk);
    });
    upstream.pipe(client);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    port: (server.address() as net.AddressInfo).port,
    take: () => statements.splice(0),
    close: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
