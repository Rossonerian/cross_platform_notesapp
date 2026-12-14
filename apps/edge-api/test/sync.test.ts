import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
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

async function setupTestApp(opts?: {
  bootstrapSecret?: string;
  corsOrigins?: readonly string[] | string;
}) {
  const pg = new PGlite();
  const db = createPgliteExecutor(pg);
  await migrateDatabase(db);
  const app = createEdgeApp({
    db,
    bootstrapSecret: opts?.bootstrapSecret ?? 'test-bootstrap-secret',
    corsOrigins: opts?.corsOrigins,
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
  secret = 'test-bootstrap-secret',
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

    const { pg, app } = await setupTestApp({ bootstrapSecret: 'super-secret' });
    const res401 = await jsonReq(app, '/v1/pair/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bootstrap-Secret': 'wrong' },
      body: JSON.stringify({}),
    });
    expect(res401.status).toBe(401);

    const res200 = await jsonReq(app, '/v1/pair/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bootstrap-Secret': 'super-secret' },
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
    const d1 = await bootstrapAndClaim(app, 'test-bootstrap-secret', 'Laptop');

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
        kdfSalt: 'salt-b64',
        kdfIterations: 100000,
        keyCheck: 'check-b64',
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
    const tenantA = await bootstrapAndClaim(app, 'test-bootstrap-secret', 'Tenant A');
    const tenantB = await bootstrapAndClaim(app, 'test-bootstrap-secret', 'Tenant B');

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
});
