import type { DocStore } from './docstore';

const UPDATES_STORE = 'updates';
const KV_STORE = 'kv';
const DOC_ID_INDEX = 'docId';
const DB_VERSION = 1;

interface UpdateRow {
  seq?: number;
  docId: string;
  data: Uint8Array;
}

function awaitTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function awaitRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

/**
 * Durable IndexedDB-backed DocStore for Web and Tauri shells.
 */
export class IndexedDbDocStore implements DocStore {
  private readonly dbName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(dbName = 'pebble') {
    this.dbName = dbName;
  }

  async loadUpdates(docId: string): Promise<Uint8Array[]> {
    const db = await this.openDb();
    const tx = db.transaction(UPDATES_STORE, 'readonly');
    const store = tx.objectStore(UPDATES_STORE);
    const index = store.index(DOC_ID_INDEX);
    const rows = (await awaitRequest(
      index.getAll(globalThis.IDBKeyRange.only(docId)),
    )) as UpdateRow[];
    await awaitTransaction(tx);
    return rows.map((row) => new Uint8Array(row.data));
  }

  async appendUpdate(docId: string, update: Uint8Array): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(UPDATES_STORE, 'readwrite');
    const store = tx.objectStore(UPDATES_STORE);
    const done = awaitTransaction(tx);
    const row: UpdateRow = { docId, data: new Uint8Array(update) };
    store.add(row);
    await done;
  }

  async replaceWithSnapshot(docId: string, snapshot: Uint8Array): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(UPDATES_STORE, 'readwrite');
    const store = tx.objectStore(UPDATES_STORE);
    const index = store.index(DOC_ID_INDEX);
    const done = awaitTransaction(tx);

    const cursorReq = index.openKeyCursor(globalThis.IDBKeyRange.only(docId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        store.delete(cursor.primaryKey);
        cursor.continue();
      } else {
        const row: UpdateRow = { docId, data: new Uint8Array(snapshot) };
        store.add(row);
      }
    };

    await done;
  }

  async deleteDoc(docId: string): Promise<void> {
    const db = await this.openDb();
    const tx = db.transaction(UPDATES_STORE, 'readwrite');
    const store = tx.objectStore(UPDATES_STORE);
    const index = store.index(DOC_ID_INDEX);
    const done = awaitTransaction(tx);

    const cursorReq = index.openKeyCursor(globalThis.IDBKeyRange.only(docId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        store.delete(cursor.primaryKey);
        cursor.continue();
      }
    };

    await done;
  }

  async listDocIds(): Promise<string[]> {
    const db = await this.openDb();
    const tx = db.transaction(UPDATES_STORE, 'readonly');
    const store = tx.objectStore(UPDATES_STORE);
    const index = store.index(DOC_ID_INDEX);
    const ids = new Set<string>();

    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));

      const cursorReq = index.openKeyCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          if (typeof cursor.key === 'string') {
            ids.add(cursor.key);
          }
          cursor.continue();
        }
      };
    });

    return [...ids];
  }

  readonly kv: DocStore['kv'] = {
    get: async (k: string): Promise<string | null> => {
      const db = await this.openDb();
      const tx = db.transaction(KV_STORE, 'readonly');
      const store = tx.objectStore(KV_STORE);
      const value = await awaitRequest(store.get(k));
      await awaitTransaction(tx);
      return typeof value === 'string' ? value : null;
    },
    set: async (k: string, v: string): Promise<void> => {
      const db = await this.openDb();
      const tx = db.transaction(KV_STORE, 'readwrite');
      const store = tx.objectStore(KV_STORE);
      const done = awaitTransaction(tx);
      store.put(v, k);
      await done;
    },
  };

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }

    const idb = globalThis.indexedDB;
    if (!idb) {
      return Promise.reject(new Error('IndexedDB is not available in this environment'));
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open(this.dbName, DB_VERSION);

      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(UPDATES_STORE)) {
          const updatesStore = db.createObjectStore(UPDATES_STORE, {
            keyPath: 'seq',
            autoIncrement: true,
          });
          updatesStore.createIndex(DOC_ID_INDEX, DOC_ID_INDEX, { unique: false });
        }
        if (!db.objectStoreNames.contains(KV_STORE)) {
          db.createObjectStore(KV_STORE);
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        // The browser can drop the connection by itself; open a new one on next use.
        db.onclose = () => {
          this.dbPromise = null;
        };
        resolve(db);
      };

      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new Error('Failed to open IndexedDB'));
      };
    });
    // open() can also throw at once, for example when the browser blocks storage.
    // Forget the failed attempt so that the next call tries again.
    const attempt = this.dbPromise;
    attempt.catch(() => {
      if (this.dbPromise === attempt) {
        this.dbPromise = null;
      }
    });

    return attempt;
  }
}

/**
 * Requests persistent browser storage via navigator.storage.persist() when supported.
 * Resolves to false when unsupported or when the request fails.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  const storage = (
    globalThis as {
      navigator?: {
        storage?: {
          persist?: () => Promise<boolean>;
        };
      };
    }
  ).navigator?.storage;

  if (typeof storage?.persist !== 'function') {
    return false;
  }

  try {
    return await storage.persist();
  } catch {
    return false;
  }
}
