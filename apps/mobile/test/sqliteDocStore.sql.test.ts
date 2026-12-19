import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { DocRepo, getBody } from '@pebble/core';
import { describe, expect, it } from 'vitest';
import { SqliteDocStore, type SqlDb, type SqlSetStatement } from '../src/sqliteDocStore';

function toSqlParams(values: unknown[] = []): SQLInputValue[] {
  return values.map((value) => {
    if (value === null || typeof value === 'string' || typeof value === 'number') {
      return value;
    }
    throw new Error(`Unexpected SQL parameter type: ${typeof value}`);
  });
}

function createRealSqlDb(rawDb: DatabaseSync): SqlDb {
  return {
    async execute(statements: string) {
      rawDb.exec(statements);
      return { changes: { changes: 0 } };
    },
    async run(sql: string, values?: unknown[]) {
      const stmt = rawDb.prepare(sql);
      const result = stmt.run(...toSqlParams(values));
      return { changes: { changes: Number(result.changes) } };
    },
    async query(sql: string, values?: unknown[]) {
      const stmt = rawDb.prepare(sql);
      const rows = stmt.all(...toSqlParams(values));
      return { values: rows };
    },
    async executeSet(set: SqlSetStatement[], transaction?: boolean) {
      const useTransaction = transaction !== false;
      if (useTransaction) {
        rawDb.exec('BEGIN');
      }
      try {
        for (const item of set) {
          const stmt = rawDb.prepare(item.statement);
          stmt.run(...toSqlParams(item.values));
        }
        if (useTransaction) {
          rawDb.exec('COMMIT');
        }
        return { changes: { changes: set.length } };
      } catch (err) {
        if (useTransaction) {
          try {
            rawDb.exec('ROLLBACK');
          } catch {
            // Ignore rollback failure if SQLite already aborted the transaction.
          }
        }
        throw err;
      }
    },
  };
}

function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  const chunkSize = 65_536;
  for (let offset = 0; offset < length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, length);
    globalThis.crypto.getRandomValues(out.subarray(offset, end));
  }
  return out;
}

describe('SqliteDocStore (node:sqlite DatabaseSync)', () => {
  it('creates updates and kv schema tables on open', async () => {
    const rawDb = new DatabaseSync(':memory:');
    const store = new SqliteDocStore(createRealSqlDb(rawDb));

    await store.ensureOpen();

    const tables = rawDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC")
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual(['kv', 'updates']);
    rawDb.close();
  });

  it('round-trips a 1 MiB random update byte-identically', async () => {
    const rawDb = new DatabaseSync(':memory:');
    const store = new SqliteDocStore(createRealSqlDb(rawDb));
    const payload = randomBytes(1024 * 1024);

    await store.appendUpdate('doc-1mib', payload);
    const loaded = await store.loadUpdates('doc-1mib');

    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toEqual(payload);
    rawDb.close();
  });

  it('preserves update order and handles 50 concurrent appendUpdate calls without loss', async () => {
    const rawDb = new DatabaseSync(':memory:');
    const store = new SqliteDocStore(createRealSqlDb(rawDb));

    const ordered = [
      new Uint8Array([10, 20]),
      new Uint8Array([30, 40]),
      new Uint8Array([50, 60]),
    ];
    for (const u of ordered) {
      await store.appendUpdate('doc-ordered', u);
    }
    expect(await store.loadUpdates('doc-ordered')).toEqual(ordered);

    const concurrent = Array.from({ length: 50 }, (_, i) => new Uint8Array([i, i + 1]));
    await Promise.all(concurrent.map((u) => store.appendUpdate('doc-concurrent', u)));

    const loadedConcurrent = await store.loadUpdates('doc-concurrent');
    expect(loadedConcurrent).toHaveLength(50);
    expect(loadedConcurrent).toEqual(concurrent);
    rawDb.close();
  });

  it('replaces updates with snapshot and keeps subsequent appends ordered after it', async () => {
    const rawDb = new DatabaseSync(':memory:');
    const store = new SqliteDocStore(createRealSqlDb(rawDb));

    await store.appendUpdate('doc-snap', new Uint8Array([1]));
    await store.appendUpdate('doc-snap', new Uint8Array([2]));

    const snapshot = new Uint8Array([99, 100]);
    const followUp = new Uint8Array([101, 102]);
    await store.replaceWithSnapshot('doc-snap', snapshot);
    expect(await store.loadUpdates('doc-snap')).toEqual([snapshot]);

    await store.appendUpdate('doc-snap', followUp);
    expect(await store.loadUpdates('doc-snap')).toEqual([snapshot, followUp]);
    rawDb.close();
  });

  it('rolls back a failing executeSet and leaves existing updates intact', async () => {
    const rawDb = new DatabaseSync(':memory:');
    const db = createRealSqlDb(rawDb);
    const store = new SqliteDocStore(db);

    const u1 = new Uint8Array([1, 2, 3]);
    const u2 = new Uint8Array([4, 5, 6]);
    await store.appendUpdate('doc-tx', u1);
    await store.appendUpdate('doc-tx', u2);

    await expect(
      db.executeSet(
        [
          { statement: 'DELETE FROM updates WHERE doc_id = ?', values: ['doc-tx'] },
          { statement: 'INSERT INTO missing_table (x) VALUES (?)', values: ['boom'] },
        ],
        true,
      ),
    ).rejects.toThrow();

    expect(await store.loadUpdates('doc-tx')).toEqual([u1, u2]);
    rawDb.close();
  });

  it('deletes a doc and lists distinct docIds', async () => {
    const rawDb = new DatabaseSync(':memory:');
    const store = new SqliteDocStore(createRealSqlDb(rawDb));

    await store.appendUpdate('doc-b', new Uint8Array([1]));
    await store.appendUpdate('doc-a', new Uint8Array([2]));
    await store.appendUpdate('doc-b', new Uint8Array([3]));
    await store.appendUpdate('doc-c', new Uint8Array([4]));

    expect(await store.listDocIds()).toEqual(['doc-a', 'doc-b', 'doc-c']);

    await store.deleteDoc('doc-b');
    expect(await store.loadUpdates('doc-b')).toEqual([]);
    expect(await store.listDocIds()).toEqual(['doc-a', 'doc-c']);
    rawDb.close();
  });

  it('reads, overwrites, and returns null for missing kv entries', async () => {
    const rawDb = new DatabaseSync(':memory:');
    const store = new SqliteDocStore(createRealSqlDb(rawDb));

    expect(await store.kv.get('missing')).toBeNull();
    await store.kv.set('theme', 'pebble-light');
    expect(await store.kv.get('theme')).toBe('pebble-light');
    await store.kv.set('theme', 'pebble-dark');
    expect(await store.kv.get('theme')).toBe('pebble-dark');
    rawDb.close();
  });

  it('persists data across a second SqliteDocStore over the same database', async () => {
    const rawDb = new DatabaseSync(':memory:');
    const store1 = new SqliteDocStore(createRealSqlDb(rawDb));

    const u1 = new Uint8Array([7, 8, 9]);
    await store1.appendUpdate('doc-persist', u1);
    await store1.kv.set('vaultId', 'v-999');

    const store2 = new SqliteDocStore(createRealSqlDb(rawDb));
    expect(await store2.loadUpdates('doc-persist')).toEqual([u1]);
    expect(await store2.listDocIds()).toEqual(['doc-persist']);
    expect(await store2.kv.get('vaultId')).toBe('v-999');
    rawDb.close();
  });

  it('converges two real Y.Doc updates loaded back through DocRepo', async () => {
    const rawDb = new DatabaseSync(':memory:');
    const store1 = new SqliteDocStore(createRealSqlDb(rawDb));
    const repo1 = new DocRepo(store1);

    const doc1 = await repo1.open('doc-yjs');
    doc1.transact(() => {
      doc1.getText('body').insert(0, 'Hello');
    });
    doc1.transact(() => {
      doc1.getText('body').insert(5, ' World');
    });
    await repo1.flush();
    repo1.close('doc-yjs');

    expect(await store1.loadUpdates('doc-yjs')).toHaveLength(2);

    const store2 = new SqliteDocStore(createRealSqlDb(rawDb));
    const repo2 = new DocRepo(store2);
    const doc2 = await repo2.open('doc-yjs');

    expect(getBody(doc2)).toBe('Hello World');
    repo2.close('doc-yjs');
    rawDb.close();
  });
});
