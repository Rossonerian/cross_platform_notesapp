import pg from 'pg';

export type SqlRow = Record<string, unknown>;

export interface SqlExecutor {
  query<T extends SqlRow = SqlRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T[]>;
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

export interface ClosableExecutor extends SqlExecutor {
  close(): Promise<void>;
}

export interface PoolLikeClient {
  query(sql: string, params?: readonly unknown[]): Promise<{ rows: unknown[] }>;
  release(err?: Error | boolean): void;
}

export interface PgConfigResult {
  connectionString: string;
  ssl: false | { rejectUnauthorized: true; ca?: string };
  connectionTimeoutMillis: number;
  query_timeout: number;
}

const STRIPPED_TLS_PARAMS = [
  'sslmode',
  'sslrootcert',
  'sslcert',
  'sslkey',
  'uselibpqcompat',
  'channel_binding',
] as const;

/** Hosts reached without leaving the machine or the provider's private network. */
function isPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '[::1]'
  ) {
    return true;
  }
  // Container names (`db`), and the private networks of Railway and Fly.
  return !lower.includes('.') || lower.endsWith('.internal') || lower.endsWith('.flycast');
}

export function buildPgConfig(databaseUrl: string, caCert?: string): PgConfigResult {
  const trimmed = databaseUrl.trim();
  if (!trimmed) {
    throw new Error('DATABASE_URL is required');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('DATABASE_URL must be a valid postgres:// or postgresql:// URL');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use postgres:// or postgresql://');
  }

  const sslMode = parsed.searchParams.get('sslmode')?.trim().toLowerCase();
  for (const param of STRIPPED_TLS_PARAMS) {
    parsed.searchParams.delete(param);
  }

  const local = isPrivateHost(parsed.hostname);
  if (!local && (sslMode === 'disable' || sslMode === 'no-verify')) {
    throw new Error('TLS encryption is required for non-local Postgres hosts');
  }

  const normalizedCa = caCert?.trim() ? caCert.replace(/\\n/g, '\n') : undefined;
  const ssl: PgConfigResult['ssl'] = local
    ? false
    : {
        rejectUnauthorized: true,
        ...(normalizedCa ? { ca: normalizedCa } : {}),
      };

  return {
    connectionString: parsed.toString(),
    ssl,
    connectionTimeoutMillis: 10_000,
    query_timeout: 30_000,
  };
}

export async function runClientTransaction<T>(
  client: PoolLikeClient,
  fn: (tx: SqlExecutor) => Promise<T>,
): Promise<T> {
  let rollbackErr: Error | undefined;
  try {
    await client.query('BEGIN');
    const txExec: SqlExecutor = {
      async query<R extends SqlRow = SqlRow>(
        sql: string,
        params?: readonly unknown[],
      ): Promise<R[]> {
        const result = await client.query(sql, params ? [...params] : undefined);
        return result.rows as R[];
      },
      async transaction<U>(nested: (tx: SqlExecutor) => Promise<U>): Promise<U> {
        return nested(txExec);
      },
    };
    const out = await fn(txExec);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rbErr) {
      rollbackErr = rbErr instanceof Error ? rbErr : new Error(String(rbErr));
    }
    throw err;
  } finally {
    if (rollbackErr) {
      client.release(rollbackErr);
    } else {
      client.release();
    }
  }
}

export function createPgPoolExecutor(
  databaseUrl: string,
  caCert?: string,
): ClosableExecutor {
  const config = buildPgConfig(databaseUrl, caCert);
  const pool = new pg.Pool({
    ...config,
    max: 10,
    idleTimeoutMillis: 30_000,
  });

  pool.on('error', (err) => {
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: 'error',
        component: 'pg-pool',
        err: err instanceof Error ? err.name : 'Error',
      }),
    );
  });

  return {
    async query<T extends SqlRow = SqlRow>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const result = await pool.query(sql, params ? [...params] : undefined);
      return result.rows as T[];
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      // The pool only listens for errors on idle clients. Without this, a connection
      // dropped between two statements would end the process.
      const ignoreError = (): void => undefined;
      client.on('error', ignoreError);
      return runClientTransaction(
        {
          query: (sql, params) => client.query(sql, params ? [...params] : undefined),
          release: (err) => {
            client.off('error', ignoreError);
            client.release(err);
          },
        },
        fn,
      );
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}

export function createPgClientExecutor(
  databaseUrl: string,
  caCert?: string,
): ClosableExecutor {
  const config = buildPgConfig(databaseUrl, caCert);
  let client: pg.Client | null = null;
  let connectPromise: Promise<pg.Client> | null = null;
  let closePromise: Promise<void> | null = null;
  let closed = false;
  let queue: Promise<void> = Promise.resolve();

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function ensureConnected(): Promise<pg.Client> {
    if (closed) {
      throw new Error('Database client is closed');
    }
    if (!connectPromise) {
      const c = new pg.Client(config);
      // The failing query reports the error; an unhandled event would end the process.
      c.on('error', () => undefined);
      client = c;
      connectPromise = c.connect().then(() => c);
    }
    return connectPromise;
  }

  return {
    query<T extends SqlRow = SqlRow>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      return enqueue(async () => {
        const c = await ensureConnected();
        const result = await c.query(sql, params ? [...params] : undefined);
        return result.rows as T[];
      });
    },
    transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return enqueue(async () => {
        const c = await ensureConnected();
        // Run directly on c inside the queued slot so nested statements do not deadlock.
        return runClientTransaction(
          {
            query: (sql, params) => c.query(sql, params ? [...params] : undefined),
            release: () => undefined,
          },
          fn,
        );
      });
    },
    close(): Promise<void> {
      if (closePromise) {
        return closePromise;
      }
      closed = true;
      closePromise = enqueue(async () => {
        if (connectPromise) {
          try {
            await connectPromise;
          } catch {
            // Connect failed; still attempt end() safely below.
          }
        }
        if (client) {
          try {
            await client.end();
          } catch {
            // Ignore close errors on failed or already-closed clients.
          }
        }
      });
      return closePromise;
    },
  };
}

function splitSqlStatements(sql: string): string[] {
  const withoutComments = sql
    .split('\n')
    .map((line) => {
      const trimmed = line.trimStart();
      return trimmed.startsWith('--') ? '' : line;
    })
    .join('\n');

  return withoutComments
    .split(';')
    .map((stmt) => stmt.trim())
    .filter((stmt) => stmt.length > 0);
}

export async function applyMigrations(
  exec: SqlExecutor,
  sqlStatements: readonly string[],
): Promise<void> {
  await exec.transaction(async (tx) => {
    for (const block of sqlStatements) {
      const statements = splitSqlStatements(block);
      for (const stmt of statements) {
        await tx.query(stmt);
      }
    }
  });
}
