import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from '@capacitor-community/sqlite';
import { base64ToBytes, bytesToBase64, type DocStore } from '@pebble/core';

export interface SqlSetStatement {
  statement: string;
  values?: unknown[];
}

export interface SqlDb {
  query(sql: string, values?: unknown[]): Promise<{ values?: unknown[] }>;
  run(sql: string, values?: unknown[], transaction?: boolean): Promise<unknown>;
  execute(statements: string, transaction?: boolean): Promise<unknown>;
  executeSet(set: SqlSetStatement[], transaction?: boolean): Promise<unknown>;
}

const DB_NAME = 'pebble';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS updates (
  doc_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  bytes_b64 TEXT NOT NULL,
  PRIMARY KEY (doc_id, seq)
);
CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
`;

function wrapCapacitorDb(conn: SQLiteDBConnection): SqlDb {
  return {
    query: (sql, values) => conn.query(sql, values),
    run: (sql, values, transaction) => conn.run(sql, values, transaction),
    execute: (statements, transaction) => conn.execute(statements, transaction),
    executeSet: (set, transaction) =>
      conn.executeSet(
        set.map((item) => ({
          statement: item.statement,
          ...(item.values !== undefined ? { values: item.values } : {}),
        })),
        transaction,
      ),
  };
}

async function openCapacitorSqlDb(dbName = DB_NAME): Promise<SqlDb> {
  const sqlite = new SQLiteConnection(CapacitorSQLite);
  // After a WebView reload or a failed open, native code can still hold a connection this
  // object does not know about, and createConnection would then fail. This closes it.
  await sqlite.checkConnectionsConsistency();
  const connCheck = await sqlite.isConnection(dbName, false);
  const conn = connCheck.result
    ? await sqlite.retrieveConnection(dbName, false)
    : await sqlite.createConnection(dbName, false, 'no-encryption', 1, false);
  const openCheck = await conn.isDBOpen();
  if (!openCheck.result) {
    await conn.open();
  }
  return wrapCapacitorDb(conn);
}

/**
 * Durable SQLite-backed DocStore for iOS and Android Capacitor shells.
 */
export class SqliteDocStore implements DocStore {
  private readonly openDbFn: () => Promise<SqlDb>;
  private openPromise: Promise<SqlDb> | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(dbOrOpener?: SqlDb | (() => Promise<SqlDb>)) {
    if (typeof dbOrOpener === 'function') {
      this.openDbFn = dbOrOpener;
    } else if (dbOrOpener !== undefined) {
      const db = dbOrOpener;
      this.openDbFn = async () => db;
    } else {
      this.openDbFn = () => openCapacitorSqlDb(DB_NAME);
    }
  }

  ensureOpen(): Promise<SqlDb> {
    if (this.openPromise !== null) {
      return this.openPromise;
    }

    const promise = (async () => {
      const db = await this.openDbFn();
      await db.execute(SCHEMA_SQL, true);
      return db;
    })().catch((err: unknown) => {
      this.openPromise = null;
      throw err;
    });

    this.openPromise = promise;
    return promise;
  }

  private withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writeQueue.then(fn, fn);
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async loadUpdates(docId: string): Promise<Uint8Array[]> {
    const db = await this.ensureOpen();
    const res = await db.query(
      'SELECT bytes_b64 FROM updates WHERE doc_id = ? ORDER BY seq ASC',
      [docId],
    );
    const rows = Array.isArray(res.values) ? res.values : [];
    const updates: Uint8Array[] = [];
    for (const row of rows) {
      if (row !== null && typeof row === 'object' && 'bytes_b64' in row) {
        const encoded = (row as { bytes_b64: unknown }).bytes_b64;
        if (typeof encoded !== 'string') {
          throw new Error(`Unreadable update row for note ${docId}`);
        }
        updates.push(base64ToBytes(encoded));
      }
    }
    return updates;
  }

  async appendUpdate(docId: string, update: Uint8Array): Promise<void> {
    return this.withWriteLock(async () => {
      const db = await this.ensureOpen();
      const encoded = bytesToBase64(update);
      await db.run(
        'INSERT INTO updates (doc_id, seq, bytes_b64) VALUES (?, COALESCE((SELECT MAX(seq) FROM updates WHERE doc_id = ?), 0) + 1, ?)',
        [docId, docId, encoded],
        true,
      );
    });
  }

  async replaceWithSnapshot(docId: string, snapshot: Uint8Array): Promise<void> {
    return this.withWriteLock(async () => {
      const db = await this.ensureOpen();
      const encoded = bytesToBase64(snapshot);
      await db.executeSet(
        [
          { statement: 'DELETE FROM updates WHERE doc_id = ?', values: [docId] },
          {
            statement: 'INSERT INTO updates (doc_id, seq, bytes_b64) VALUES (?, 1, ?)',
            values: [docId, encoded],
          },
        ],
        true,
      );
    });
  }

  async deleteDoc(docId: string): Promise<void> {
    return this.withWriteLock(async () => {
      const db = await this.ensureOpen();
      await db.executeSet(
        [{ statement: 'DELETE FROM updates WHERE doc_id = ?', values: [docId] }],
        true,
      );
    });
  }

  async listDocIds(): Promise<string[]> {
    const db = await this.ensureOpen();
    const res = await db.query('SELECT DISTINCT doc_id FROM updates ORDER BY doc_id ASC');
    const rows = Array.isArray(res.values) ? res.values : [];
    const ids: string[] = [];
    for (const row of rows) {
      if (row !== null && typeof row === 'object' && 'doc_id' in row) {
        const docId = (row as { doc_id: unknown }).doc_id;
        if (typeof docId === 'string') {
          ids.push(docId);
        }
      }
    }
    return ids;
  }

  readonly kv: DocStore['kv'] = {
    get: async (k: string): Promise<string | null> => {
      const db = await this.ensureOpen();
      const res = await db.query('SELECT v FROM kv WHERE k = ? LIMIT 1', [k]);
      const rows = Array.isArray(res.values) ? res.values : [];
      const first = rows[0];
      if (first !== null && typeof first === 'object' && 'v' in first) {
        const val = (first as { v: unknown }).v;
        return typeof val === 'string' ? val : null;
      }
      return null;
    },
    set: async (k: string, v: string): Promise<void> => {
      return this.withWriteLock(async () => {
        const db = await this.ensureOpen();
        await db.run(
          'INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v',
          [k, v],
          true,
        );
      });
    },
  };
}
