import { describe, expect, it, vi } from 'vitest';
import { SqliteDocStore, type SqlDb, type SqlSetStatement } from '../src/sqliteDocStore';

interface UpdateRow {
  doc_id: string;
  seq: number;
  bytes_b64: string;
}

function createFakeSqlDb(): {
  db: SqlDb;
  executeCalls: string[];
  executeSetCalls: Array<{ set: SqlSetStatement[]; transaction: boolean | undefined }>;
} {
  const updates: UpdateRow[] = [];
  const kv = new Map<string, string>();
  const executeCalls: string[] = [];
  const executeSetCalls: Array<{ set: SqlSetStatement[]; transaction: boolean | undefined }> = [];

  const applyStatement = (sql: string, values: unknown[] = []): void => {
    if (sql.startsWith('INSERT INTO updates')) {
      const docId = String(values[0]);
      if (values.length === 3) {
        // COALESCE((SELECT MAX(seq) FROM updates WHERE doc_id = ?), 0) + 1
        const targetDoc = String(values[1]);
        const maxSeq = updates
          .filter((r) => r.doc_id === targetDoc)
          .reduce((max, r) => Math.max(max, r.seq), 0);
        updates.push({
          doc_id: docId,
          seq: maxSeq + 1,
          bytes_b64: String(values[2]),
        });
      } else {
        updates.push({
          doc_id: docId,
          seq: 1,
          bytes_b64: String(values[1]),
        });
      }
      return;
    }

    if (sql.startsWith('DELETE FROM updates WHERE doc_id = ?')) {
      const docId = String(values[0]);
      for (let i = updates.length - 1; i >= 0; i--) {
        if (updates[i]?.doc_id === docId) {
          updates.splice(i, 1);
        }
      }
      return;
    }

    if (sql.startsWith('INSERT INTO kv')) {
      kv.set(String(values[0]), String(values[1]));
    }
  };

  const db: SqlDb = {
    async query(sql, values = []) {
      if (sql.startsWith('SELECT bytes_b64 FROM updates')) {
        const docId = String(values[0]);
        const rows = updates
          .filter((r) => r.doc_id === docId)
          .sort((a, b) => a.seq - b.seq)
          .map((r) => ({ bytes_b64: r.bytes_b64 }));
        return { values: rows };
      }
      if (sql.startsWith('SELECT DISTINCT doc_id FROM updates')) {
        const ids = [...new Set(updates.map((r) => r.doc_id))].sort();
        return { values: ids.map((doc_id) => ({ doc_id })) };
      }
      if (sql.startsWith('SELECT v FROM kv')) {
        const key = String(values[0]);
        const val = kv.get(key);
        return { values: val !== undefined ? [{ v: val }] : [] };
      }
      return { values: [] };
    },
    async run(sql, values = []) {
      // Yield a microtask so concurrent un-mutexed writes would race if not serialized
      await Promise.resolve();
      applyStatement(sql, values);
      return { changes: { changes: 1 } };
    },
    async execute(statements) {
      executeCalls.push(statements);
      return { changes: { changes: 0 } };
    },
    async executeSet(set, transaction) {
      executeSetCalls.push({ set, transaction });
      for (const item of set) {
        applyStatement(item.statement, item.values ?? []);
      }
      return { changes: { changes: set.length } };
    },
  };

  return { db, executeCalls, executeSetCalls };
}

describe('SqliteDocStore', () => {
  it('runs single-flight ensureOpen across concurrent operations', async () => {
    const fake = createFakeSqlDb();
    const opener = vi.fn(async () => {
      await Promise.resolve();
      return fake.db;
    });
    const store = new SqliteDocStore(opener);

    await Promise.all([
      store.ensureOpen(),
      store.ensureOpen(),
      store.listDocIds(),
      store.kv.get('missing'),
    ]);

    expect(opener).toHaveBeenCalledTimes(1);
    expect(fake.executeCalls).toHaveLength(1);
  });

  it('appends and loads identical Uint8Arrays in seq order under concurrent writes', async () => {
    const fake = createFakeSqlDb();
    const store = new SqliteDocStore(fake.db);

    const u1 = new Uint8Array([1, 2, 3, 255]);
    const u2 = new Uint8Array([4, 5, 6, 0]);
    const u3 = new Uint8Array([7, 8, 9, 128]);

    await Promise.all([
      store.appendUpdate('doc-a', u1),
      store.appendUpdate('doc-a', u2),
      store.appendUpdate('doc-a', u3),
      store.appendUpdate('doc-b', u1),
    ]);

    expect(await store.loadUpdates('doc-a')).toEqual([u1, u2, u3]);
    expect(await store.loadUpdates('doc-b')).toEqual([u1]);
    expect(await store.listDocIds()).toEqual(['doc-a', 'doc-b']);
  });

  it('replaces updates with snapshot and deletes docs atomically via executeSet(set, true)', async () => {
    const fake = createFakeSqlDb();
    const store = new SqliteDocStore(fake.db);

    await store.appendUpdate('doc-1', new Uint8Array([1, 1]));
    await store.appendUpdate('doc-1', new Uint8Array([2, 2]));
    await store.appendUpdate('doc-2', new Uint8Array([9, 9]));

    const snap = new Uint8Array([42, 43, 44]);
    await store.replaceWithSnapshot('doc-1', snap);
    expect(await store.loadUpdates('doc-1')).toEqual([snap]);

    await store.deleteDoc('doc-1');
    expect(await store.loadUpdates('doc-1')).toEqual([]);
    expect(await store.listDocIds()).toEqual(['doc-2']);

    expect(fake.executeSetCalls).toHaveLength(2);
    expect(fake.executeSetCalls[0]?.transaction).toBe(true);
    expect(fake.executeSetCalls[1]?.transaction).toBe(true);
  });

  it('reads and writes kv entries and returns null for missing keys', async () => {
    const fake = createFakeSqlDb();
    const store = new SqliteDocStore(fake.db);

    expect(await store.kv.get('vaultId')).toBeNull();
    await store.kv.set('vaultId', 'v-123');
    expect(await store.kv.get('vaultId')).toBe('v-123');
    await store.kv.set('vaultId', 'v-456');
    expect(await store.kv.get('vaultId')).toBe('v-456');
  });
});
