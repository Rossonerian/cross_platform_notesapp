import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createEdgeApp } from '../src/app.js';
import { buildPgConfig, runClientTransaction, type SqlExecutor, type SqlRow } from '../src/db.js';
import { migrateDatabase } from '../src/migrate.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL?.trim() ?? '';

function assertLoopbackDatabaseUrl(rawUrl: string): void {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  if (host !== 'localhost' && host !== '127.0.0.1' && host !== '::1' && host !== '[::1]') {
    throw new Error('TEST_DATABASE_URL must point to a loopback host');
  }
}

function createSchemaPool(rawUrl: string, schemaName: string): pg.Pool {
  const cfg = buildPgConfig(rawUrl);
  return new pg.Pool({
    ...cfg,
    max: 4,
    options: `-c search_path=${schemaName},public`,
  });
}

function poolToExecutor(pool: pg.Pool): SqlExecutor {
  return {
    async query<T extends SqlRow = SqlRow>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const res = await pool.query(sql, params ? [...params] : undefined);
      return res.rows as T[];
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      return runClientTransaction(client, fn);
    },
  };
}

describe.skipIf(!TEST_DB_URL)('Postgres concurrent push race', () => {
  it('serializes concurrent pushes via FOR UPDATE on edge_vaults so pullers never skip updates', async () => {
    assertLoopbackDatabaseUrl(TEST_DB_URL);

    const schemaName = `race_test_${crypto.randomUUID().replace(/-/g, '')}`;
    const adminPool = new pg.Pool(buildPgConfig(TEST_DB_URL));
    await adminPool.query(`CREATE SCHEMA "${schemaName}"`);

    const poolX = createSchemaPool(TEST_DB_URL, schemaName);
    const poolY = createSchemaPool(TEST_DB_URL, schemaName);
    const poolPull = createSchemaPool(TEST_DB_URL, schemaName);

    try {
      const execXBase = poolToExecutor(poolX);
      const execY = poolToExecutor(poolY);
      const execPull = poolToExecutor(poolPull);

      await migrateDatabase(execXBase);

      let holdFirstPushCommit = false;
      let firstPushReachedEnd!: () => void;
      const firstPushReady = new Promise<void>((resolve) => {
        firstPushReachedEnd = resolve;
      });
      let releaseFirstPush!: () => void;
      const firstPushGate = new Promise<void>((resolve) => {
        releaseFirstPush = resolve;
      });

      const execX: SqlExecutor = {
        query: (sql, params) => execXBase.query(sql, params),
        transaction: (fn) =>
          execXBase.transaction(async (tx) => {
            const out = await fn(tx);
            if (holdFirstPushCommit) {
              holdFirstPushCommit = false;
              firstPushReachedEnd();
              await firstPushGate;
            }
            return out;
          }),
      };

      const secret = 'race-test-bootstrap-secret-32-chars';
      const appX = createEdgeApp({ db: execX, bootstrapSecret: secret });
      const appY = createEdgeApp({ db: execY, bootstrapSecret: secret });
      const appPull = createEdgeApp({ db: execPull, bootstrapSecret: secret });

      const createRes = await appX.request('/v1/pair/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bootstrap-Secret': secret,
        },
        body: JSON.stringify({}),
      });
      const { code } = (await createRes.json()) as { code: string };

      const claimRes = await appX.request('/v1/pair/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, deviceName: 'Device X' }),
      });
      const { token } = (await claimRes.json()) as { token: string };

      const noteId = crypto.randomUUID();
      const uX = crypto.randomUUID();
      const uY = crypto.randomUUID();

      // Seed the note first
      await appX.request('/v1/sync/push', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          registry: [{ id: noteId, kind: 'note', deletedAt: null }],
          updates: [],
        }),
      });

      // Start X's push and pause it after acquiring seq, before COMMIT
      holdFirstPushCommit = true;
      const pushXPromise = appX.request('/v1/sync/push', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          registry: [],
          updates: [
            {
              clientUpdateId: uX,
              noteId,
              clientId: 'cx',
              payloadB64: btoa('from-x'),
              encrypted: false,
            },
          ],
        }),
      });

      await firstPushReady;

      // Start Y's push: it must wait on FOR UPDATE lock held by X
      let yFinished = false;
      const pushYPromise = Promise.resolve(
        appY.request('/v1/sync/push', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            registry: [],
            updates: [
              {
                clientUpdateId: uY,
                noteId,
                clientId: 'cy',
                payloadB64: btoa('from-y'),
                encrypted: false,
              },
            ],
          }),
        }),
      ).then((r) => {
          yFinished = true;
          return r;
        });

      await new Promise((r) => setTimeout(r, 75));
      expect(yFinished).toBe(false);

      // Release X's commit; Y can now proceed
      releaseFirstPush();
      const [resX, resY] = await Promise.all([pushXPromise, pushYPromise]);
      expect(resX.status).toBe(200);
      expect(resY.status).toBe(200);

      // Puller ends up with both updates
      const seenIds: string[] = [];
      let sinceSeq = 0;
      while (true) {
        const pullRes = await appPull.request(`/v1/sync/pull?sinceSeq=${sinceSeq}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        expect(pullRes.status).toBe(200);
        const body = (await pullRes.json()) as {
          updates: Array<{ clientUpdateId: string }>;
          latestSeq: number;
          hasMore: boolean;
        };
        for (const u of body.updates) {
          seenIds.push(u.clientUpdateId);
        }
        sinceSeq = body.latestSeq;
        if (!body.hasMore) {
          break;
        }
      }
      expect(seenIds).toContain(uX);
      expect(seenIds).toContain(uY);
    } finally {
      await Promise.all([poolX.end(), poolY.end(), poolPull.end()]);
      await adminPool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
      await adminPool.end();
    }
  });
});
