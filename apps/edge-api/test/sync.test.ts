import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import edgeEntry from '../src/index.js';
import { createEdgeApp } from '../src/app.js';
import type { SqlExecutor, SqlRow } from '../src/db.js';
import { migrateDatabase } from '../src/migrate.js';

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

const TEST_BOOTSTRAP_SECRET = 'test-bootstrap-secret-at-least-32-chars';

async function setupTestApp(opts?: {
  bootstrapSecret?: string;
  corsOrigins?: readonly string[] | string;
  now?: () => Date;
  log?: (line: string) => void;
}) {
  const pg = new PGlite();
  const db = createPgliteExecutor(pg);
  await migrateDatabase(db);
  const app = createEdgeApp({
    db,
    bootstrapSecret: opts?.bootstrapSecret ?? TEST_BOOTSTRAP_SECRET,
    corsOrigins: opts?.corsOrigins,
    now: opts?.now,
    log: opts?.log,
  });
  return { pg, db, app };
}

async function jsonReq(
  app: ReturnType<typeof createEdgeApp>,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; headers: Headers; body: Record<string, unknown> }> {
  const res = await app.request(path, init);
  const text = await res.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: res.status, headers: res.headers, body };
}

async function bootstrapAndClaim(
  app: ReturnType<typeof createEdgeApp>,
  secret = TEST_BOOTSTRAP_SECRET,
  deviceName = 'Device 1',
): Promise<{ token: string; deviceId: string; vaultId: string }> {
  const createRes = await jsonReq(app, '/v1/pair/create', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Bootstrap-Secret': secret,
    },
    body: JSON.stringify({}),
  });
  expect(createRes.status).toBe(200);
  const code = String(createRes.body.code);

  const claimRes = await jsonReq(app, '/v1/pair/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, deviceName }),
  });
  expect(claimRes.status).toBe(200);
  return {
    token: String(claimRes.body.token),
    deviceId: String(claimRes.body.deviceId),
    vaultId: String(claimRes.body.vaultId),
  };
}

describe('@pebble/edge-api', () => {
  it('enforces Device-1 bootstrap secret (503 unset, 401 bad, 200 valid) and concurrent double-claim race', async () => {
    const noSecret = await setupTestApp({ bootstrapSecret: '' });
    const res503 = await jsonReq(noSecret.app, '/v1/pair/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bootstrap-Secret': 'any' },
      body: JSON.stringify({}),
    });
    expect(res503.status).toBe(503);
    await noSecret.pg.close();

    const longSecret = 'super-secret-at-least-32-characters-long';
    const { pg, app } = await setupTestApp({ bootstrapSecret: longSecret });
    const res401 = await jsonReq(app, '/v1/pair/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bootstrap-Secret': 'wrong' },
      body: JSON.stringify({}),
    });
    expect(res401.status).toBe(401);

    const res200 = await jsonReq(app, '/v1/pair/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bootstrap-Secret': longSecret },
      body: JSON.stringify({}),
    });
    expect(res200.status).toBe(200);
    const code = String(res200.body.code);

    const [c1, c2] = await Promise.all([
      jsonReq(app, '/v1/pair/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, deviceName: 'Phone A' }),
      }),
      jsonReq(app, '/v1/pair/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, deviceName: 'Phone B' }),
      }),
    ]);

    const statuses = [c1.status, c2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 401]);
    await pg.close();
  });

  it('converges two paired clients with pin/archive/delete and enforces clientUpdateId idempotency', async () => {
    const { pg, app } = await setupTestApp();
    const d1 = await bootstrapAndClaim(app, TEST_BOOTSTRAP_SECRET, 'Laptop');

    const pair2 = await jsonReq(app, '/v1/pair/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({}),
    });
    expect(pair2.status).toBe(200);

    const claim2 = await jsonReq(app, '/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: String(pair2.body.code), deviceName: 'Tablet' }),
    });
    expect(claim2.status).toBe(200);
    const d2Token = String(claim2.body.token);

    const noteId = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const payload1 = btoa('hello-world');

    const push1 = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [
          {
            id: noteId,
            kind: 'note',
            deletedAt: null,
            plainIndex: { title: 'First', tags: ['alpha'], pinned: true, archived: false },
          },
        ],
        updates: [
          {
            clientUpdateId: u1,
            noteId,
            clientId: 'c1',
            payloadB64: payload1,
            encrypted: false,
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    });
    expect(push1.status).toBe(200);
    expect(push1.body.ackIds).toEqual([u1]);

    // Duplicate clientUpdateId push is idempotent
    const pushDup = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [],
        updates: [
          {
            clientUpdateId: u1,
            noteId,
            clientId: 'c1',
            payloadB64: payload1,
            encrypted: false,
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    });
    expect(pushDup.status).toBe(200);
    expect(pushDup.body.ackIds).toEqual([u1]);

    const pull2 = await jsonReq(app, '/v1/sync/pull?sinceSeq=0', {
      headers: { Authorization: `Bearer ${d2Token}` },
    });
    expect(pull2.status).toBe(200);
    const pulledUpdates = pull2.body.updates as Array<Record<string, unknown>>;
    const pulledReg = pull2.body.registry as Array<Record<string, unknown>>;
    expect(pulledUpdates).toHaveLength(1);
    expect(pulledUpdates[0]?.payloadB64).toBe(payload1);
    expect(pulledReg[0]?.plainIndex).toEqual({
      title: 'First',
      tags: ['alpha'],
      pinned: true,
      archived: false,
    });

    // Client 2 archives and soft-deletes
    const deletedAt = new Date().toISOString();
    const u2 = crypto.randomUUID();
    const push2 = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d2Token}`,
      },
      body: JSON.stringify({
        registry: [
          {
            id: noteId,
            kind: 'note',
            deletedAt,
            plainIndex: { title: 'First', tags: ['alpha'], pinned: false, archived: true },
          },
        ],
        updates: [
          {
            clientUpdateId: u2,
            noteId,
            clientId: 'c2',
            payloadB64: btoa('archived-delta'),
            encrypted: false,
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    });
    expect(push2.status).toBe(200);

    const pull1 = await jsonReq(app, `/v1/sync/pull?sinceSeq=${String(pull2.body.latestSeq)}`, {
      headers: { Authorization: `Bearer ${d1.token}` },
    });
    expect(pull1.status).toBe(200);
    const p1Updates = pull1.body.updates as Array<Record<string, unknown>>;
    const p1Reg = pull1.body.registry as Array<Record<string, unknown>>;
    expect(p1Updates).toHaveLength(1);
    expect(p1Updates[0]?.clientUpdateId).toBe(u2);
    expect(p1Reg[0]?.deletedAt).toBeTruthy();
    expect((p1Reg[0]?.plainIndex as Record<string, unknown>).archived).toBe(true);
    await pg.close();
  });

  it('prunes <= compactUpToSeq while preserving updates with seq > compactUpToSeq (Condition C2)', async () => {
    const { pg, app } = await setupTestApp();
    const d1 = await bootstrapAndClaim(app);
    const noteId = crypto.randomUUID();

    // Push 105 deltas
    const updates = Array.from({ length: 105 }, (_, i) => ({
      clientUpdateId: crypto.randomUUID(),
      noteId,
      clientId: 'c1',
      payloadB64: btoa(`u-${i}`),
      encrypted: false,
      createdAt: new Date().toISOString(),
    }));

    const pushInitial = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [
          {
            id: noteId,
            kind: 'note',
            deletedAt: null,
            plainIndex: { title: 'Compaction', tags: [], pinned: false, archived: false },
          },
        ],
        updates,
      }),
    });
    expect(pushInitial.status).toBe(200);

    const beforePull = await jsonReq(app, '/v1/sync/pull?sinceSeq=0', {
      headers: { Authorization: `Bearer ${d1.token}` },
    });
    const beforeUpdates = beforePull.body.updates as Array<{ seq: number }>;
    expect(beforeUpdates).toHaveLength(105);
    const compactUpToSeq = beforeUpdates[99]?.seq ?? 0;

    // Push snapshot compacting up to seq #100 while updates 101..105 already exist
    const snapId = crypto.randomUUID();
    const pushSnap = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [],
        updates: [
          {
            clientUpdateId: snapId,
            noteId,
            clientId: 'c1',
            payloadB64: btoa('snapshot'),
            encrypted: false,
            isSnapshot: true,
            compactUpToSeq,
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    });
    expect(pushSnap.status).toBe(200);

    const afterPull = await jsonReq(app, '/v1/sync/pull?sinceSeq=0', {
      headers: { Authorization: `Bearer ${d1.token}` },
    });
    const surviving = afterPull.body.updates as Array<{ seq: number; clientUpdateId: string }>;
    // 5 updates with seq > compactUpToSeq + 1 snapshot = 6 surviving rows
    expect(surviving).toHaveLength(6);
    expect(surviving.every((u) => u.seq > compactUpToSeq)).toBe(true);
    expect(surviving.some((u) => u.clientUpdateId === snapId)).toBe(true);
    await pg.close();
  });

  it('scrubs plaintext index when E2EE enabled and blocks unencrypted/plainIndex/downgrade (409) (Condition C4)', async () => {
    const { pg, db, app } = await setupTestApp();
    const d1 = await bootstrapAndClaim(app);
    const noteId = crypto.randomUUID();

    await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [
          {
            id: noteId,
            kind: 'note',
            deletedAt: null,
            plainIndex: { title: 'Plain', tags: ['t1'], pinned: true, archived: false },
          },
        ],
        updates: [
          {
            clientUpdateId: crypto.randomUUID(),
            noteId,
            clientId: 'c1',
            payloadB64: btoa('plain'),
            encrypted: false,
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    });

    const enableE2ee = await jsonReq(app, '/v1/vault/e2ee', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        enabled: true,
        kdfSalt: btoa('0123456789abcdef'),
        kdfIterations: 600000,
        keyCheck: btoa('check-value'),
      }),
    });
    expect(enableE2ee.status).toBe(200);

    // Downgrade blocked with 409
    const downgrade = await jsonReq(app, '/v1/vault/e2ee', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        enabled: false,
        kdfSalt: null,
        kdfIterations: null,
        keyCheck: null,
      }),
    });
    expect(downgrade.status).toBe(409);

    // Unencrypted update blocked with 409
    const unencRes = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [],
        updates: [
          {
            clientUpdateId: crypto.randomUUID(),
            noteId,
            clientId: 'c1',
            payloadB64: btoa('bad'),
            encrypted: false,
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    });
    expect(unencRes.status).toBe(409);

    // Non-empty plainIndex blocked with 409
    const plainRes = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [
          {
            id: noteId,
            kind: 'note',
            deletedAt: null,
            plainIndex: { title: 'Leak', tags: [], pinned: false, archived: false },
          },
        ],
        updates: [],
      }),
    });
    expect(plainRes.status).toBe(409);

    // Omitting plainIndex scrubs existing plaintext columns to NULL / '{}'
    const scrubPush = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [{ id: noteId, kind: 'note', deletedAt: null }],
        updates: [
          {
            clientUpdateId: crypto.randomUUID(),
            noteId,
            clientId: 'c1',
            payloadB64: btoa('encrypted-bytes'),
            encrypted: true,
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    });
    expect(scrubPush.status).toBe(200);

    const dbRows = await db.query<{
      title: string | null;
      tags: string[];
      pinned: boolean | null;
      archived: boolean | null;
    }>('SELECT title, tags, pinned, archived FROM notes WHERE id = $1', [noteId]);
    expect(dbRows[0]).toEqual({
      title: null,
      tags: [],
      pinned: null,
      archived: null,
    });
    await pg.close();
  });

  it('isolates tenants on empty-registry push (403) and device revoke (404)', async () => {
    const { pg, app } = await setupTestApp();
    const tenantA = await bootstrapAndClaim(app, TEST_BOOTSTRAP_SECRET, 'Tenant A');
    const tenantB = await bootstrapAndClaim(app, TEST_BOOTSTRAP_SECRET, 'Tenant B');

    const noteA = crypto.randomUUID();
    await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tenantA.token}`,
      },
      body: JSON.stringify({
        registry: [{ id: noteA, kind: 'note', deletedAt: null }],
        updates: [],
      }),
    });

    // Cross-tenant empty-registry push referencing Tenant A's noteId -> 403
    const crossPush = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tenantB.token}`,
      },
      body: JSON.stringify({
        registry: [],
        updates: [
          {
            clientUpdateId: crypto.randomUUID(),
            noteId: noteA,
            clientId: 'b1',
            payloadB64: btoa('hijack'),
            encrypted: false,
            createdAt: new Date().toISOString(),
          },
        ],
      }),
    });
    expect(crossPush.status).toBe(403);

    // Cross-tenant revoke is isolated
    const crossRevoke = await jsonReq(app, '/v1/pair/revoke', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tenantB.token}`,
      },
      body: JSON.stringify({ deviceId: tenantA.deviceId }),
    });
    expect(crossRevoke.status).toBe(404);

    // Tenant A remains active
    const pullA = await jsonReq(app, '/v1/sync/pull?sinceSeq=0', {
      headers: { Authorization: `Bearer ${tenantA.token}` },
    });
    expect(pullA.status).toBe(200);
    await pg.close();
  });

  it('coerces string-BIGINT seq and latestSeq to numbers', async () => {
    const noteId = crypto.randomUUID();
    const updateId = crypto.randomUUID();
    const mockDb: SqlExecutor = {
      async query<T extends SqlRow = SqlRow>(sql: string): Promise<T[]> {
        if (sql.includes('FROM edge_devices')) {
          return [{ id: 'dev-1', user_id: 'user-1', vault_id: 'vault-1' }] as unknown as T[];
        }
        if (sql.includes('FROM note_updates') && sql.includes('ORDER BY seq ASC')) {
          return [
            {
              seq: '42',
              client_update_id: updateId,
              note_id: noteId,
              client_id: 'c1',
              payload: new Uint8Array([1, 2, 3]),
              encrypted: false,
              is_snapshot: false,
              created_at: new Date().toISOString(),
            },
          ] as unknown as T[];
        }
        if (sql.includes('FROM notes')) {
          return [] as unknown as T[];
        }
        if (sql.includes('MAX(seq)')) {
          return [{ latest_seq: '42' }] as unknown as T[];
        }
        return [] as unknown as T[];
      },
      async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
        return fn(mockDb);
      },
    };

    const app = createEdgeApp({ db: mockDb });
    const pull = await jsonReq(app, '/v1/sync/pull?sinceSeq=0', {
      headers: { Authorization: 'Bearer any-token' },
    });
    expect(pull.status).toBe(200);
    expect(pull.body.latestSeq).toBe(42);
    expect(typeof pull.body.latestSeq).toBe('number');
    const updates = pull.body.updates as Array<{ seq: unknown }>;
    expect(updates[0]?.seq).toBe(42);
    expect(typeof updates[0]?.seq).toBe('number');
  });

  it('enforces fail-closed CORS and push/pull batch & payload caps', async () => {
    const closed = await setupTestApp({ corsOrigins: '' });
    const closedRes = await jsonReq(closed.app, '/v1/health', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(closedRes.status).toBe(200);
    expect(closedRes.headers.get('Access-Control-Allow-Origin')).toBeNull();
    await closed.pg.close();

    const { pg, app } = await setupTestApp({
      corsOrigins: ['https://app.pebble.example'],
    });
    const allowedRes = await jsonReq(app, '/v1/health', {
      headers: { Origin: 'https://app.pebble.example' },
    });
    expect(allowedRes.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://app.pebble.example',
    );
    const deniedRes = await jsonReq(app, '/v1/health', {
      headers: { Origin: 'https://other.example' },
    });
    expect(deniedRes.headers.get('Access-Control-Allow-Origin')).toBeNull();

    const d1 = await bootstrapAndClaim(app);
    const noteId = crypto.randomUUID();

    // Push > 500 updates rejected (400)
    const tooManyUpdates = Array.from({ length: 501 }, () => ({
      clientUpdateId: crypto.randomUUID(),
      noteId,
      clientId: 'c1',
      payloadB64: btoa('x'),
      encrypted: false,
      createdAt: new Date().toISOString(),
    }));
    const capUpdatesRes = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({ registry: [], updates: tooManyUpdates }),
    });
    expect(capUpdatesRes.status).toBe(400);

    // Push > 2 MiB rejected (413)
    const hugeBody = JSON.stringify({
      registry: [],
      updates: [
        {
          clientUpdateId: crypto.randomUUID(),
          noteId,
          clientId: 'c1',
          payloadB64: 'A'.repeat(2 * 1024 * 1024 + 100),
          encrypted: false,
          createdAt: new Date().toISOString(),
        },
      ],
    });
    const capBodyRes = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: hugeBody,
    });
    expect(capBodyRes.status).toBe(413);

    // Pull pagination (> 500 updates sets hasMore: true)
    const batch1 = Array.from({ length: 500 }, (_, i) => ({
      clientUpdateId: crypto.randomUUID(),
      noteId,
      clientId: 'c1',
      payloadB64: btoa(`b1-${i}`),
      encrypted: false,
      createdAt: new Date().toISOString(),
    }));
    const batch2 = Array.from({ length: 5 }, (_, i) => ({
      clientUpdateId: crypto.randomUUID(),
      noteId,
      clientId: 'c1',
      payloadB64: btoa(`b2-${i}`),
      encrypted: false,
      createdAt: new Date().toISOString(),
    }));

    await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [{ id: noteId, kind: 'note', deletedAt: null }],
        updates: batch1,
      }),
    });
    await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({ registry: [], updates: batch2 }),
    });

    const page1 = await jsonReq(app, '/v1/sync/pull?sinceSeq=0', {
      headers: { Authorization: `Bearer ${d1.token}` },
    });
    expect(page1.status).toBe(200);
    expect((page1.body.updates as unknown[]).length).toBe(500);
    expect(page1.body.hasMore).toBe(true);

    const page2 = await jsonReq(
      app,
      `/v1/sync/pull?sinceSeq=${String(page1.body.latestSeq)}`,
      { headers: { Authorization: `Bearer ${d1.token}` } },
    );
    expect(page2.status).toBe(200);
    expect((page2.body.updates as unknown[]).length).toBe(5);
    expect(page2.body.hasMore).toBe(false);

    await pg.close();
  });

  it('S1: first statement in push transaction locks edge_vaults with FOR UPDATE', async () => {
    const pg = new PGlite();
    const baseDb = createPgliteExecutor(pg);
    await migrateDatabase(baseDb);

    const recordedTxSql: string[] = [];
    let recordTx = false;
    const db: SqlExecutor = {
      query: (sql, params) => baseDb.query(sql, params),
      transaction: (fn) =>
        baseDb.transaction(async (tx) => {
          const wrappedTx: SqlExecutor = {
            query: (sql, params) => {
              if (recordTx) {
                recordedTxSql.push(sql);
              }
              return tx.query(sql, params);
            },
            transaction: (nested) => nested(wrappedTx),
          };
          return fn(wrappedTx);
        }),
    };

    const app = createEdgeApp({ db, bootstrapSecret: TEST_BOOTSTRAP_SECRET });
    const d1 = await bootstrapAndClaim(app);

    recordTx = true;
    const noteId = crypto.randomUUID();
    const pushRes = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [{ id: noteId, kind: 'note', deletedAt: null }],
        updates: [],
      }),
    });
    recordTx = false;

    expect(pushRes.status).toBe(200);
    expect(recordedTxSql.length).toBeGreaterThan(0);
    expect(recordedTxSql[0]).toMatch(/FROM\s+edge_vaults/i);
    expect(recordedTxSql[0]).toMatch(/FOR\s+UPDATE/i);
    await pg.close();
  });

  it('S2: pull derives latestSeq from returned rows so concurrent commits are not skipped', async () => {
    const pg = new PGlite();
    const baseDb = createPgliteExecutor(pg);
    await migrateDatabase(baseDb);

    const noteId = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const u2 = crypto.randomUUID();
    let userIdForInject = '';
    let injectAfterSelect = false;

    const db: SqlExecutor = {
      async query<T extends SqlRow = SqlRow>(
        sql: string,
        params?: readonly unknown[],
      ): Promise<T[]> {
        const rows = await baseDb.query<T>(sql, params);
        if (
          injectAfterSelect &&
          sql.includes('FROM note_updates') &&
          sql.includes('ORDER BY seq ASC')
        ) {
          injectAfterSelect = false;
          await baseDb.query(
            `INSERT INTO note_updates (client_update_id, note_id, user_id, client_id, payload, encrypted, is_snapshot)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [u2, noteId, userIdForInject, 'c2', new Uint8Array([9, 8, 7]), false, false],
          );
        }
        return rows;
      },
      transaction: (fn) => baseDb.transaction(fn),
    };

    const app = createEdgeApp({ db, bootstrapSecret: TEST_BOOTSTRAP_SECRET });
    const d1 = await bootstrapAndClaim(app);
    userIdForInject = d1.vaultId;

    const push1 = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [{ id: noteId, kind: 'note', deletedAt: null }],
        updates: [
          {
            clientUpdateId: u1,
            noteId,
            clientId: 'c1',
            payloadB64: btoa('first'),
            encrypted: false,
          },
        ],
      }),
    });
    expect(push1.status).toBe(200);

    injectAfterSelect = true;
    const pull1 = await jsonReq(app, '/v1/sync/pull?sinceSeq=0', {
      headers: { Authorization: `Bearer ${d1.token}` },
    });
    expect(pull1.status).toBe(200);
    const updates1 = pull1.body.updates as Array<{ clientUpdateId: string; seq: number }>;
    expect(updates1).toHaveLength(1);
    expect(updates1[0]?.clientUpdateId).toBe(u1);
    expect(pull1.body.latestSeq).toBe(updates1[0]?.seq);

    const pull2 = await jsonReq(
      app,
      `/v1/sync/pull?sinceSeq=${String(pull1.body.latestSeq)}`,
      { headers: { Authorization: `Bearer ${d1.token}` } },
    );
    expect(pull2.status).toBe(200);
    const updates2 = pull2.body.updates as Array<{ clientUpdateId: string; seq: number }>;
    expect(updates2).toHaveLength(1);
    expect(updates2[0]?.clientUpdateId).toBe(u2);

    const pull3 = await jsonReq(
      app,
      `/v1/sync/pull?sinceSeq=${String(pull2.body.latestSeq)}`,
      { headers: { Authorization: `Bearer ${d1.token}` } },
    );
    expect(pull3.status).toBe(200);
    expect(pull3.body.updates).toEqual([]);
    expect(pull3.body.latestSeq).toBe(pull2.body.latestSeq);

    await pg.close();
  });

  it('S3: validates E2EE params and handles idempotent vs conflicting PUT /v1/vault/e2ee', async () => {
    const { pg, app } = await setupTestApp();
    const d1 = await bootstrapAndClaim(app);

    const validSalt = btoa('0123456789abcdef');
    const validKeyCheck = btoa('key-check-bytes');

    const badCases = [
      { enabled: true, kdfSalt: validSalt, kdfIterations: 599999, keyCheck: validKeyCheck },
      { enabled: true, kdfSalt: validSalt, kdfIterations: 5000001, keyCheck: validKeyCheck },
      { enabled: true, kdfSalt: validSalt, kdfIterations: 600000.5, keyCheck: validKeyCheck },
      { enabled: true, kdfSalt: btoa('short'), kdfIterations: 600000, keyCheck: validKeyCheck },
      { enabled: true, kdfSalt: 'not!base64!', kdfIterations: 600000, keyCheck: validKeyCheck },
      { enabled: true, kdfSalt: validSalt, kdfIterations: 600000, keyCheck: '' },
      { enabled: true, kdfSalt: validSalt, kdfIterations: 600000, keyCheck: 'bad!' },
    ];
    for (const payload of badCases) {
      const res = await jsonReq(app, '/v1/vault/e2ee', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${d1.token}`,
        },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(400);
    }

    const enableRes = await jsonReq(app, '/v1/vault/e2ee', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        enabled: true,
        kdfSalt: validSalt,
        kdfIterations: 600000,
        keyCheck: validKeyCheck,
      }),
    });
    expect(enableRes.status).toBe(200);
    expect(enableRes.body).toEqual({ ok: true });

    // Identical repeat returns 200 { ok: true }
    const repeatRes = await jsonReq(app, '/v1/vault/e2ee', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        enabled: true,
        kdfSalt: validSalt,
        kdfIterations: 600000,
        keyCheck: validKeyCheck,
      }),
    });
    expect(repeatRes.status).toBe(200);
    expect(repeatRes.body).toEqual({ ok: true });

    // Different params return 409
    const conflictRes = await jsonReq(app, '/v1/vault/e2ee', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        enabled: true,
        kdfSalt: validSalt,
        kdfIterations: 700000,
        keyCheck: validKeyCheck,
      }),
    });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.error).toBe('Encryption is already on for this vault');

    await pg.close();
  });

  it('S4: rejects invalid/unknown items per-note without blocking valid items and resolves dailyDate collisions', async () => {
    const { pg, app } = await setupTestApp();
    const d1 = await bootstrapAndClaim(app);
    const tenantB = await bootstrapAndClaim(app, TEST_BOOTSTRAP_SECRET, 'Tenant B');

    const validNoteId = crypto.randomUUID();
    const validUpdateId = crypto.randomUUID();
    const badB64NoteId = crypto.randomUUID();
    const badB64UpdateId = crypto.randomUUID();
    const unknownNoteId = crypto.randomUUID();
    const unknownUpdateId = crypto.randomUUID();
    const badDateNoteId = crypto.randomUUID();
    const nullByteNoteId = crypto.randomUUID();

    const pushRes = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [
          {
            id: validNoteId,
            kind: 'note',
            deletedAt: null,
            plainIndex: { title: 'Valid', tags: ['ok'], pinned: false, archived: false },
          },
          { id: 'not-a-uuid', kind: 'note', deletedAt: null },
          { id: badDateNoteId, kind: 'daily', dailyDate: '2026-02-30', deletedAt: null },
          {
            id: nullByteNoteId,
            kind: 'note',
            deletedAt: null,
            plainIndex: { title: 'bad\u0000title', tags: [], pinned: false, archived: false },
          },
          { id: badB64NoteId, kind: 'note', deletedAt: null },
        ],
        updates: [
          {
            clientUpdateId: validUpdateId,
            noteId: validNoteId,
            clientId: 'c1',
            payloadB64: btoa('good'),
            encrypted: false,
          },
          {
            clientUpdateId: badB64UpdateId,
            noteId: badB64NoteId,
            clientId: 'c1',
            payloadB64: '!!!not-base64!!!',
            encrypted: false,
          },
          {
            clientUpdateId: unknownUpdateId,
            noteId: unknownNoteId,
            clientId: 'c1',
            payloadB64: btoa('orphan'),
            encrypted: false,
          },
        ],
      }),
    });

    expect(pushRes.status).toBe(200);
    expect(pushRes.body.ackIds).toEqual([validUpdateId]);
    expect(pushRes.body.rejected).toEqual([
      { noteId: 'not-a-uuid', reason: 'invalid' },
      { noteId: badDateNoteId, reason: 'invalid' },
      { noteId: nullByteNoteId, reason: 'invalid' },
      { noteId: badB64NoteId, reason: 'invalid' },
      { noteId: unknownNoteId, reason: 'unknown_note' },
    ]);

    // Daily date collision: two different notes for the same day
    const daily1 = crypto.randomUUID();
    const daily2 = crypto.randomUUID();
    const daily3 = crypto.randomUUID();
    const du1 = crypto.randomUUID();
    const du2 = crypto.randomUUID();
    const du3 = crypto.randomUUID();

    const dailyPush1 = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [
          { id: daily1, kind: 'daily', dailyDate: '2026-05-01', deletedAt: null },
          { id: daily2, kind: 'daily', dailyDate: '2026-05-01', deletedAt: null },
        ],
        updates: [
          { clientUpdateId: du1, noteId: daily1, clientId: 'c1', payloadB64: btoa('d1'), encrypted: false },
          { clientUpdateId: du2, noteId: daily2, clientId: 'c1', payloadB64: btoa('d2'), encrypted: false },
        ],
      }),
    });
    expect(dailyPush1.status).toBe(200);
    expect(dailyPush1.body.rejected).toEqual([]);
    expect(dailyPush1.body.ackIds).toEqual([du1, du2]);

    // Existing DB row wins over incoming note
    const dailyPush2 = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [{ id: daily3, kind: 'daily', dailyDate: '2026-05-01', deletedAt: null }],
        updates: [
          { clientUpdateId: du3, noteId: daily3, clientId: 'c1', payloadB64: btoa('d3'), encrypted: false },
        ],
      }),
    });
    expect(dailyPush2.status).toBe(200);
    expect(dailyPush2.body.rejected).toEqual([]);
    expect(dailyPush2.body.ackIds).toEqual([du3]);

    const pullRes = await jsonReq(app, '/v1/sync/pull?sinceSeq=0', {
      headers: { Authorization: `Bearer ${d1.token}` },
    });
    const reg = pullRes.body.registry as Array<{ id: string; dailyDate?: string }>;
    expect(reg.find((r) => r.id === daily1)?.dailyDate).toBe('2026-05-01');
    expect(reg.find((r) => r.id === daily2)?.dailyDate).toBeUndefined();
    expect(reg.find((r) => r.id === daily3)?.dailyDate).toBeUndefined();

    // Cross-tenant registry conflict still returns 403
    const crossReg = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tenantB.token}`,
      },
      body: JSON.stringify({
        registry: [{ id: validNoteId, kind: 'note', deletedAt: null }],
        updates: [],
      }),
    });
    expect(crossReg.status).toBe(403);

    await pg.close();
  });

  it('S5: uses constant statement count regardless of batch size and preserves request seq order', async () => {
    const pg = new PGlite();
    const baseDb = createPgliteExecutor(pg);
    await migrateDatabase(baseDb);

    let txCount = 0;
    let counting = false;
    const db: SqlExecutor = {
      query: (sql, params) => baseDb.query(sql, params),
      transaction: (fn) =>
        baseDb.transaction(async (tx) => {
          const wrappedTx: SqlExecutor = {
            query: (sql, params) => {
              if (counting) {
                txCount++;
              }
              return tx.query(sql, params);
            },
            transaction: (nested) => nested(wrappedTx),
          };
          return fn(wrappedTx);
        }),
    };

    const app = createEdgeApp({ db, bootstrapSecret: TEST_BOOTSTRAP_SECRET });
    const d1 = await bootstrapAndClaim(app);

    const makeBatch = (n: number) => {
      const registry = Array.from({ length: n }, () => ({
        id: crypto.randomUUID(),
        kind: 'note' as const,
        deletedAt: null,
        plainIndex: { title: 'Batch', tags: ['a', 'b'], pinned: false, archived: false },
      }));
      const updates = registry.map((r) => ({
        clientUpdateId: crypto.randomUUID(),
        noteId: r.id,
        clientId: 'c1',
        payloadB64: btoa('payload'),
        encrypted: false,
      }));
      return { registry, updates };
    };

    const batch3 = makeBatch(3);
    txCount = 0;
    counting = true;
    const res3 = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify(batch3),
    });
    counting = false;
    const count3 = txCount;
    expect(res3.status).toBe(200);

    const batch100 = makeBatch(100);
    txCount = 0;
    counting = true;
    const res100 = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify(batch100),
    });
    counting = false;
    const count100 = txCount;
    expect(res100.status).toBe(200);
    expect(count100).toBe(count3);

    // Check seq order equals request order for 50 updates
    const orderNoteId = crypto.randomUUID();
    const updates50 = Array.from({ length: 50 }, (_, i) => ({
      clientUpdateId: crypto.randomUUID(),
      noteId: orderNoteId,
      clientId: 'c1',
      payloadB64: btoa(`item-${i}`),
      encrypted: false,
    }));
    const res50 = await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({
        registry: [{ id: orderNoteId, kind: 'note', deletedAt: null }],
        updates: updates50,
      }),
    });
    expect(res50.status).toBe(200);

    const pullRes = await jsonReq(app, '/v1/sync/pull?sinceSeq=0', {
      headers: { Authorization: `Bearer ${d1.token}` },
    });
    const pulledForOrder = (
      pullRes.body.updates as Array<{ noteId: string; clientUpdateId: string; seq: number }>
    ).filter((u) => u.noteId === orderNoteId);
    expect(pulledForOrder.map((u) => u.clientUpdateId)).toEqual(
      updates50.map((u) => u.clientUpdateId),
    );

    await pg.close();
  });

  it('sets security headers on 200, 401, 404, 413, and 500 responses', async () => {
    const { pg, app } = await setupTestApp();
    const res200 = await app.request('/v1/health');
    expect(res200.status).toBe(200);
    expect(res200.headers.get('Cache-Control')).toBe('no-store');
    expect(res200.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res200.headers.get('X-Request-Id')).toBeTruthy();

    const res401 = await app.request('/v1/vault');
    expect(res401.status).toBe(401);
    expect(res401.headers.get('Cache-Control')).toBe('no-store');
    expect(res401.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res401.headers.get('X-Request-Id')).toBeTruthy();

    const res404 = await app.request('/v1/does-not-exist');
    expect(res404.status).toBe(404);
    expect(res404.headers.get('Cache-Control')).toBe('no-store');
    expect(res404.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res404.headers.get('X-Request-Id')).toBeTruthy();

    const d1 = await bootstrapAndClaim(app);
    const res413 = await app.request('/v1/pair/revoke', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({ deviceId: 'a'.repeat(70 * 1024) }),
    });
    expect(res413.status).toBe(413);
    expect(res413.headers.get('Cache-Control')).toBe('no-store');
    expect(res413.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res413.headers.get('X-Request-Id')).toBeTruthy();
    await pg.close();

    const failingDb: SqlExecutor = {
      async query() {
        const err = Object.assign(new Error('db boom'), { code: '08006' });
        throw err;
      },
      async transaction(fn) {
        return fn(failingDb);
      },
    };
    const logs: string[] = [];
    const errApp = createEdgeApp({ db: failingDb, log: (l) => logs.push(l) });
    const res500 = await errApp.request('/v1/health');
    expect(res500.status).toBe(500);
    expect(res500.headers.get('Cache-Control')).toBe('no-store');
    expect(res500.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res500.headers.get('X-Request-Id')).toBeTruthy();
    expect(logs).toHaveLength(1);
    const parsedLog = JSON.parse(logs[0] ?? '{}') as Record<string, unknown>;
    expect(parsedLog.status).toBe(500);
    expect(parsedLog.err).toBe('Error:08006');
  });

  it('rejects streamed oversize bodies without Content-Length with 413', async () => {
    const { pg, app } = await setupTestApp();
    const d1 = await bootstrapAndClaim(app);

    const makeChunkedStream = (totalBytes: number, chunkBytes = 64 * 1024) => {
      let sent = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= totalBytes) {
            controller.close();
            return;
          }
          const size = Math.min(chunkBytes, totalBytes - sent);
          controller.enqueue(new Uint8Array(size).fill(65));
          sent += size;
        },
      });
    };

    const claimStreamReq = new Request('http://localhost/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: makeChunkedStream(70 * 1024, 16 * 1024),
      duplex: 'half',
    } as RequestInit);
    const claimRes = await app.fetch(claimStreamReq);
    expect(claimRes.status).toBe(413);

    const pushStreamReq = new Request('http://localhost/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: makeChunkedStream(2 * 1024 * 1024 + 4096, 256 * 1024),
      duplex: 'half',
    } as RequestInit);
    const pushRes = await app.fetch(pushStreamReq);
    expect(pushRes.status).toBe(413);

    await pg.close();
  });

  it('caps /v1/sync/pull at 1.5 MiB per page, loses nothing, and sends registry only on last page', async () => {
    const { pg, app } = await setupTestApp();
    const d1 = await bootstrapAndClaim(app);
    const noteId = crypto.randomUUID();

    // 4 updates of 500 KiB raw (~667 KiB base64 each = ~2.66 MiB total)
    const rawChunk = new Uint8Array(500 * 1024).fill(7);
    let bin = '';
    for (let i = 0; i < rawChunk.length; i++) {
      bin += String.fromCharCode(rawChunk[i] ?? 0);
    }
    const bigB64 = btoa(bin);

    const updateIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      const id = crypto.randomUUID();
      updateIds.push(id);
      const pushRes = await jsonReq(app, '/v1/sync/push', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${d1.token}`,
        },
        body: JSON.stringify({
          registry: i === 0 ? [{ id: noteId, kind: 'note', deletedAt: null }] : [],
          updates: [
            {
              clientUpdateId: id,
              noteId,
              clientId: 'c1',
              payloadB64: bigB64,
              encrypted: false,
            },
          ],
        }),
      });
      expect(pushRes.status).toBe(200);
    }

    const collectedIds: string[] = [];
    let cursor = 0;
    let pages = 0;

    while (true) {
      pages++;
      const pullRes = await jsonReq(app, `/v1/sync/pull?sinceSeq=${cursor}`, {
        headers: { Authorization: `Bearer ${d1.token}` },
      });
      expect(pullRes.status).toBe(200);
      const pageUpdates = pullRes.body.updates as Array<{ clientUpdateId: string; seq: number }>;
      const pageReg = pullRes.body.registry as unknown[];
      for (const u of pageUpdates) {
        collectedIds.push(u.clientUpdateId);
      }
      cursor = Number(pullRes.body.latestSeq);
      if (pullRes.body.hasMore) {
        expect(pageReg).toEqual([]);
      } else {
        expect(pageReg).toHaveLength(1);
        break;
      }
    }

    expect(pages).toBeGreaterThan(1);
    expect(collectedIds).toEqual(updateIds);
    await pg.close();
  });

  it('emits structured JSON logs with no tokens, pairing codes, or note titles', async () => {
    const logs: string[] = [];
    const { pg, app } = await setupTestApp({ log: (line) => logs.push(line) });

    const createRes = await jsonReq(app, '/v1/pair/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bootstrap-Secret': TEST_BOOTSTRAP_SECRET,
      },
      body: JSON.stringify({}),
    });
    const pairingCode = String(createRes.body.code);

    const claimRes = await jsonReq(app, '/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: pairingCode, deviceName: 'LogTest' }),
    });
    const token = String(claimRes.body.token);

    const secretTitle = 'TOP_SECRET_NOTE_TITLE_XYZ';
    await jsonReq(app, '/v1/sync/push', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        registry: [
          {
            id: crypto.randomUUID(),
            kind: 'note',
            deletedAt: null,
            plainIndex: { title: secretTitle, tags: [], pinned: false, archived: false },
          },
        ],
        updates: [],
      }),
    });

    await app.request('/v1/unknown-route');

    const joined = logs.join('\n');
    expect(joined).not.toContain(TEST_BOOTSTRAP_SECRET);
    expect(joined).not.toContain(pairingCode);
    expect(joined).not.toContain(token);
    expect(joined).not.toContain(secretTitle);

    const parsed = logs.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(parsed.some((e) => e.route === '/v1/sync/push' && e.status === 200)).toBe(true);
    expect(parsed.some((e) => e.route === 'unmatched' && e.status === 404)).toBe(true);
    for (const entry of parsed) {
      expect(typeof entry.ts).toBe('string');
      expect(typeof entry.reqId).toBe('string');
      expect(typeof entry.method).toBe('string');
      expect(typeof entry.route).toBe('string');
      expect(typeof entry.status).toBe('number');
      expect(typeof entry.ms).toBe('number');
    }

    await pg.close();
  });

  it('returns 503 when EDGE_BOOTSTRAP_SECRET is shorter than 32 characters', async () => {
    const { pg, app } = await setupTestApp({ bootstrapSecret: 'short-secret-31-chars-123456789' });
    const res = await jsonReq(app, '/v1/pair/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bootstrap-Secret': 'short-secret-31-chars-123456789',
      },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('EDGE_BOOTSTRAP_SECRET must be at least 32 characters');
    await pg.close();
  });

  it('rate-limits 20 pairing failures per minute with 429 and recovers after window', async () => {
    let nowMs = 1_700_000_000_000;
    const { pg, app } = await setupTestApp({ now: () => new Date(nowMs) });
    const d1 = await bootstrapAndClaim(app);

    for (let i = 0; i < 10; i++) {
      const r1 = await jsonReq(app, '/v1/pair/create', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bootstrap-Secret': 'wrong-secret',
        },
        body: JSON.stringify({}),
      });
      expect(r1.status).toBe(401);

      const r2 = await jsonReq(app, '/v1/pair/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'bad-code', deviceName: 'Phone' }),
      });
      expect(r2.status).toBe(401);
    }

    const limitedCreate = await jsonReq(app, '/v1/pair/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bootstrap-Secret': TEST_BOOTSTRAP_SECRET,
      },
      body: JSON.stringify({}),
    });
    expect(limitedCreate.status).toBe(429);
    expect(Number(limitedCreate.headers.get('Retry-After'))).toBeGreaterThan(0);

    const limitedClaim = await jsonReq(app, '/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'anything', deviceName: 'Phone' }),
    });
    expect(limitedClaim.status).toBe(429);
    expect(Number(limitedClaim.headers.get('Retry-After'))).toBeGreaterThan(0);

    // Valid device token on /v1/pair/create is never limited
    const deviceCreate = await jsonReq(app, '/v1/pair/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${d1.token}`,
      },
      body: JSON.stringify({}),
    });
    expect(deviceCreate.status).toBe(200);

    // Advance clock past 60s window -> recovers
    nowMs += 61_000;
    const recoveredCreate = await jsonReq(app, '/v1/pair/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Bootstrap-Secret': TEST_BOOTSTRAP_SECRET,
      },
      body: JSON.stringify({}),
    });
    expect(recoveredCreate.status).toBe(200);

    await pg.close();
  });

  it('edge entry returns 503 with security headers when DATABASE_URL is missing', async () => {
    const res = await edgeEntry.fetch(new Request('http://localhost/v1/health'), {});
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Request-Id')).toBeTruthy();
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe('DATABASE_URL is not configured');
  });
});
