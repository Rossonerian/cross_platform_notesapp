import * as Y from 'yjs';

export interface DocStore {
  loadUpdates(docId: string): Promise<Uint8Array[]>;
  appendUpdate(docId: string, update: Uint8Array): Promise<void>; // must be durable before resolve
  replaceWithSnapshot(docId: string, snapshot: Uint8Array): Promise<void>; // compaction
  deleteDoc(docId: string): Promise<void>;
  listDocIds(): Promise<string[]>;
  kv: {
    get(k: string): Promise<string | null>;
    set(k: string, v: string): Promise<void>;
  };
}

export interface DocRepoOptions {
  compactAfter?: number;
}

interface OpenDocEntry {
  doc: Y.Doc;
  handler: (update: Uint8Array, origin: unknown) => void;
}

const DEFAULT_COMPACT_AFTER = 100;

/**
 * Manages open Y.Doc instances backed by a durable DocStore.
 */
export class DocRepo {
  private readonly store: DocStore;
  private readonly compactAfter: number;
  private readonly docs = new Map<string, OpenDocEntry>();
  private readonly opening = new Map<string, Promise<Y.Doc>>();
  private readonly pending = new Set<Promise<void>>();

  constructor(store: DocStore, opts?: DocRepoOptions) {
    this.store = store;
    this.compactAfter = opts?.compactAfter ?? DEFAULT_COMPACT_AFTER;
  }

  /**
   * Returns a cached Y.Doc if already open; otherwise loads stored updates,
   * applies them with origin 'load', and persists all subsequent updates.
   */
  async open(docId: string): Promise<Y.Doc> {
    const existing = this.docs.get(docId);
    if (existing) {
      return existing.doc;
    }

    const inFlight = this.opening.get(docId);
    if (inFlight) {
      return inFlight;
    }

    const promise = this.loadAndSubscribe(docId);
    this.opening.set(docId, promise);
    try {
      return await promise;
    } finally {
      this.opening.delete(docId);
    }
  }

  /**
   * Resolves once all pending appendUpdate calls have settled.
   */
  async flush(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]);
    }
  }

  /**
   * Compacts stored updates for docId into a single snapshot if the update
   * count exceeds compactAfter. Returns true if compaction occurred.
   */
  async compact(docId: string): Promise<boolean> {
    await this.flush();

    const updates = await this.store.loadUpdates(docId);
    if (updates.length <= this.compactAfter) {
      return false;
    }

    const openEntry = this.docs.get(docId);
    let snapshot: Uint8Array;
    if (openEntry) {
      snapshot = Y.encodeStateAsUpdate(openEntry.doc);
    } else {
      const tempDoc = new Y.Doc();
      try {
        for (const update of updates) {
          Y.applyUpdate(tempDoc, update, 'load');
        }
        snapshot = Y.encodeStateAsUpdate(tempDoc);
      } finally {
        tempDoc.destroy();
      }
    }

    // Edits made while replaceWithSnapshot runs may be appended and then deleted by it,
    // without being in the snapshot. Re-append everything after the snapshot's state vector;
    // Yjs applies duplicates idempotently, so an update stored twice is harmless.
    const snapshotVector = openEntry ? Y.encodeStateVector(openEntry.doc) : null;
    await this.store.replaceWithSnapshot(docId, snapshot);
    if (openEntry && snapshotVector) {
      const missed = Y.encodeStateAsUpdate(openEntry.doc, snapshotVector);
      if (!isEmptyUpdate(missed)) {
        this.trackWrite(this.store.appendUpdate(docId, missed));
        await this.flush();
      }
    }
    return true;
  }

  /**
   * Unsubscribes and destroys a cached Y.Doc instance.
   */
  close(docId: string): void {
    const entry = this.docs.get(docId);
    if (!entry) {
      return;
    }
    entry.doc.off('update', entry.handler);
    entry.doc.destroy();
    this.docs.delete(docId);
  }

  private async loadAndSubscribe(docId: string): Promise<Y.Doc> {
    const updates = await this.store.loadUpdates(docId);
    const doc = new Y.Doc();
    for (const update of updates) {
      Y.applyUpdate(doc, update, 'load');
    }

    const handler = (update: Uint8Array, origin: unknown): void => {
      if (origin === 'load') {
        return;
      }
      this.trackWrite(this.store.appendUpdate(docId, update));
    };

    doc.on('update', handler);
    this.docs.set(docId, { doc, handler });
    return doc;
  }

  private trackWrite(promise: Promise<void>): void {
    const tracked = promise.finally(() => {
      this.pending.delete(tracked);
    });
    this.pending.add(tracked);
  }
}

/** An update with no structs and no deletions encodes as [0, 0]. */
function isEmptyUpdate(update: Uint8Array): boolean {
  return update.length === 2 && update[0] === 0 && update[1] === 0;
}
