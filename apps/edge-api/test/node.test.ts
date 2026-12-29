import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import type { SqlExecutor, SqlRow } from '../src/db.js';
import { migrateDatabase } from '../src/migrate.js';
import { startServer } from '../src/node.js';

function createPgliteExecutor(pg: PGlite): SqlExecutor {
  const exec: SqlExecutor = {
    async query<T extends SqlRow = SqlRow>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const res = await pg.query<T>(sql, params ? [...params] : undefined);
      return res.rows;
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return pg.transaction(async (tx) => {
        const txExec: SqlExecutor = {
          async query<R extends SqlRow = SqlRow>(
            sql: string,
            params?: readonly unknown[],
          ): Promise<R[]> {
            const res = await tx.query<R>(sql, params ? [...params] : undefined);
            return res.rows;
          },
          async transaction<U>(nested: (t: SqlExecutor) => Promise<U>): Promise<U> {
            return nested(txExec);
          },
        };
        return fn(txExec);
      });
    },
  };
  return exec;
}

describe('node HTTP server', () => {
  it('serves /v1/health, streams request bodies, and closes cleanly', async () => {
    const pg = new PGlite();
    const db = createPgliteExecutor(pg);
    await migrateDatabase(db);

    const bootstrapSecret = 'node-test-bootstrap-secret-32-chars';
    const server = await startServer({
      host: '127.0.0.1',
      port: 0,
      db,
      bootstrapSecret,
      log: () => undefined,
    });

    try {
      const healthRes = await fetch(`${server.url}/v1/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ ok: true });

      const createRes = await fetch(`${server.url}/v1/pair/create`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bootstrap-Secret': bootstrapSecret,
        },
        body: JSON.stringify({}),
      });
      expect(createRes.status).toBe(200);
      const { code } = (await createRes.json()) as { code: string };

      const claimRes = await fetch(`${server.url}/v1/pair/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, deviceName: 'Node Test' }),
      });
      expect(claimRes.status).toBe(200);
      const claimBody = (await claimRes.json()) as { token?: string };
      expect(typeof claimBody.token).toBe('string');
    } finally {
      await server.close();
      await pg.close();
    }
  });
});
