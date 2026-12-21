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
  /** Called with a message when a note update could not be stored, and with null once all are stored. */
  onSaveError?: (message: string | null) => void;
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
  /** Updates that could not be stored. Later edits depend on them, so they must never be dropped. */
  private readonly failed = new Map<string, Uint8Array[]>();
  private readonly onSaveError: ((message: string | null) => void) | undefined;
  private retryInFlight: Promise<void> | null = null;
  private lastError = '';

  constructor(store: DocStore, opts?: DocRepoOptions) {
    this.store = store;
    this.onSaveError = opts?.onSaveError;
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
   * Resolves once every update is stored. Tries failed updates again once, and
   * rejects if any still cannot be stored.
   */
  async flush(): Promise<void> {
    await this.settle();
    if (this.failed.size > 0) {
      await this.retryFailed();
      await this.settle();
    }
    if (this.failed.size > 0) {
      throw new Error(`Could not save changes: ${this.lastError}`);
    }
  }

  private async settle(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]);
    }
  }

  private retryFailed(): Promise<void> {
    this.retryInFlight ??= this.runRetry().finally(() => {
      this.retryInFlight = null;
    });
    return this.retryInFlight;
  }

  private async runRetry(): Promise<void> {
    for (const [docId, updates] of [...this.failed]) {
      const count = updates.length;
      try {
        await this.store.appendUpdate(docId, Y.mergeUpdates(updates.slice(0, count)));
      } catch (err) {
        this.reportFailure(err);
        return;
      }
      updates.splice(0, count);
      if (updates.length === 0) {
        this.failed.delete(docId);
      }
    }
    if (this.failed.size === 0) {
      this.onSaveError?.(null);
    }
  }

  private reportFailure(err: unknown): void {
    this.lastError = err instanceof Error ? err.message : String(err);
    this.onSaveError?.(this.lastError);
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
        this.write(docId, missed);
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
    // Edits still waiting to be stored must stay visible after a close and reopen.
    for (const update of this.failed.get(docId) ?? []) {
      Y.applyUpdate(doc, update, 'load');
    }

    const handler = (update: Uint8Array, origin: unknown): void => {
      if (origin === 'load') {
        return;
      }
      this.write(docId, update);
    };

    doc.on('update', handler);
    this.docs.set(docId, { doc, handler });
    return doc;
  }

  private write(docId: string, update: Uint8Array): void {
    const tracked = this.store
      .appendUpdate(docId, update)
      .then(
        () => {
          if (this.failed.size > 0) {
            void this.retryFailed();
          }
        },
        (err: unknown) => {
          const list = this.failed.get(docId);
          if (list) {
            list.push(update);
          } else {
            this.failed.set(docId, [update]);
          }
          this.reportFailure(err);
        },
      )
      .finally(() => {
        this.pending.delete(tracked);
      });
    this.pending.add(tracked);
  }
}

/** An update with no structs and no deletions encodes as [0, 0]. */
function isEmptyUpdate(update: Uint8Array): boolean {
  return update.length === 2 && update[0] === 0 && update[1] === 0;
}
