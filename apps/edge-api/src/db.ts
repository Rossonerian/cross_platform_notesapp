import { Pool } from '@neondatabase/serverless';

export type SqlRow = Record<string, unknown>;

export interface SqlExecutor {
  query<T extends SqlRow = SqlRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<T[]>;
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
}

export function createNeonExecutor(databaseUrl: string): SqlExecutor {
  if (!databaseUrl.trim()) {
    throw new Error('DATABASE_URL is required');
  }
  const pool = new Pool({ connectionString: databaseUrl });

  const exec: SqlExecutor = {
    async query<T extends SqlRow = SqlRow>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const result = await pool.query(sql, params ? [...params] : undefined);
      return result.rows as T[];
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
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
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
  };

  return exec;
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
