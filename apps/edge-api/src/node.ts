import { existsSync, realpathSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { createEdgeApp } from './app.js';
import {
  createPgPoolExecutor,
  type ClosableExecutor,
  type SqlExecutor,
} from './db.js';
import { readServerConfig } from './env.js';
import { loadLocalEnvFile } from './env-file.js';

interface NodeRequestInit extends RequestInit {
  duplex?: 'half';
}

export interface StartServerOptions {
  host?: string;
  port?: number;
  db?: SqlExecutor | ClosableExecutor;
  databaseUrl?: string;
  caCert?: string;
  bootstrapSecret?: string;
  corsOrigins?: string | readonly string[];
  log?: (line: string) => void;
}

export interface RunningServer {
  url: string;
  close: () => Promise<void>;
}

function isClosable(db: SqlExecutor | ClosableExecutor): db is ClosableExecutor {
  return typeof (db as ClosableExecutor).close === 'function';
}

function toWebRequest(req: IncomingMessage): Request {
  // Routes only use the path, so the Host header is never trusted here.
  const url = new URL(`http://localhost${req.url?.startsWith('/') ? req.url : '/'}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else {
      headers.set(key, value);
    }
  }

  const method = req.method ?? 'GET';
  const init: NodeRequestInit = { method, headers };
  if (method !== 'GET' && method !== 'HEAD') {
    init.body = Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>;
    init.duplex = 'half';
  }
  return new Request(url, init);
}

async function writeWebResponse(
  res: Response,
  nodeRes: ServerResponse,
): Promise<void> {
  nodeRes.statusCode = res.status;
  res.headers.forEach((value, key) => {
    nodeRes.setHeader(key, value);
  });

  if (!res.body) {
    nodeRes.end();
    return;
  }

  const reader = res.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (nodeRes.destroyed) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      if (value) {
        if (!nodeRes.write(value)) {
          await new Promise<void>((resolve) => {
            // 'close' covers a client that left while the buffer was full.
            const done = (): void => {
              nodeRes.off('drain', done);
              nodeRes.off('close', done);
              resolve();
            };
            nodeRes.once('drain', done);
            nodeRes.once('close', done);
          });
        }
      }
    }
  } finally {
    reader.releaseLock();
    nodeRes.end();
  }
}

export async function startServer(
  opts: StartServerOptions = {},
): Promise<RunningServer> {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 8787;

  const ownsDb = !opts.db;
  const db: SqlExecutor | ClosableExecutor =
    opts.db ?? createPgPoolExecutor(opts.databaseUrl ?? '', opts.caCert);

  const app = createEdgeApp({
    db,
    bootstrapSecret: opts.bootstrapSecret,
    corsOrigins: opts.corsOrigins,
    log: opts.log,
  });

  const server = createServer((req, nodeRes) => {
    let webReq: Request;
    try {
      webReq = toWebRequest(req);
    } catch {
      // A malformed address or a method such as TRACE must not end the process.
      nodeRes.statusCode = 400;
      nodeRes.setHeader('Content-Type', 'application/json; charset=utf-8');
      nodeRes.end(JSON.stringify({ error: 'Bad request' }));
      return;
    }
    void Promise.resolve(app.fetch(webReq))
      .then((webRes) => writeWebResponse(webRes, nodeRes))
      .catch(() => {
        if (!nodeRes.headersSent) {
          nodeRes.statusCode = 500;
          nodeRes.setHeader('Content-Type', 'application/json; charset=utf-8');
          nodeRes.end(JSON.stringify({ error: 'Internal server error' }));
        } else {
          nodeRes.end();
        }
      });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      if (err.code === 'EADDRINUSE') {
        reject(new Error(`Port ${port} on ${host} is already in use.`));
      } else {
        reject(new Error(`Server failed to bind on ${host}:${port}: ${err.message}`));
      }
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(
      err.code === 'EADDRINUSE'
        ? `Port ${port} on ${host} is already in use.`
        : `HTTP server error: ${err.message}`,
    );
  });

  const addr = server.address() as AddressInfo;
  const boundHost = addr.family === 'IPv6' ? `[${addr.address}]` : addr.address;
  const url = `http://${boundHost}:${addr.port}`;

  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closing) {
      return closing;
    }
    closing = new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        if (ownsDb && isClosable(db)) {
          db.close().then(resolve, reject);
        } else {
          resolve();
        }
      });
    });
    return closing;
  };

  return { url, close };
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return existsSync(entry) && import.meta.url === pathToFileURL(realpathSync(entry)).href;
}

if (isDirectExecution()) {
  loadLocalEnvFile();
  const config = readServerConfig(process.env);
  if (!config.databaseUrl) {
    console.error(
      'Error: DATABASE_URL is not set. Set DATABASE_URL to a postgres:// or postgresql:// connection string and restart.',
    );
    process.exit(1);
  }

  const host = process.env.HOST?.trim() || '127.0.0.1';
  const rawPort = process.env.PORT?.trim();
  const port = rawPort ? Number(rawPort) : 8787;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('Error: PORT must be an integer between 0 and 65535.');
    process.exit(1);
  }

  startServer({
    host,
    port,
    databaseUrl: config.databaseUrl,
    caCert: config.caCert,
    bootstrapSecret: config.bootstrapSecret,
    corsOrigins: config.corsOrigins,
  })
    .then((running) => {
      console.log(`Pebble edge-api listening on ${running.url}`);

      let shuttingDown = false;
      const shutdown = (signal: string) => {
        if (shuttingDown) {
          return;
        }
        shuttingDown = true;
        console.log(`Received ${signal}, shutting down...`);
        const forceTimer = setTimeout(() => {
          console.error('Shutdown timed out after 10s; forcing exit.');
          process.exit(1);
        }, 10_000);
        forceTimer.unref();

        running
          .close()
          .then(() => {
            clearTimeout(forceTimer);
            process.exit(0);
          })
          .catch((err) => {
            clearTimeout(forceTimer);
            console.error(
              `Error during shutdown: ${err instanceof Error ? err.message : String(err)}`,
            );
            process.exit(1);
          });
      };

      process.on('SIGINT', () => shutdown('SIGINT'));
      process.on('SIGTERM', () => shutdown('SIGTERM'));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
