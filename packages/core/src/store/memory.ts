import type { DocStore } from './docstore';

/**
 * In-memory DocStore implementation for tests. Copies Uint8Arrays on write and read.
 */
export class MemoryDocStore implements DocStore {
  private readonly updates = new Map<string, Uint8Array[]>();
  private readonly kvMap = new Map<string, string>();

  async loadUpdates(docId: string): Promise<Uint8Array[]> {
    const list = this.updates.get(docId);
    if (!list) {
      return [];
    }
    return list.map((u) => new Uint8Array(u));
  }

  async appendUpdate(docId: string, update: Uint8Array): Promise<void> {
    const copy = new Uint8Array(update);
    const list = this.updates.get(docId);
    if (list) {
      list.push(copy);
    } else {
      this.updates.set(docId, [copy]);
    }
  }

  async replaceWithSnapshot(docId: string, snapshot: Uint8Array): Promise<void> {
    this.updates.set(docId, [new Uint8Array(snapshot)]);
  }

  async deleteDoc(docId: string): Promise<void> {
    this.updates.delete(docId);
  }

  async listDocIds(): Promise<string[]> {
    return [...this.updates.keys()];
  }

  readonly kv: DocStore['kv'] = {
    get: async (k: string): Promise<string | null> => {
      return this.kvMap.get(k) ?? null;
    },
    set: async (k: string, v: string): Promise<void> => {
      this.kvMap.set(k, v);
    },
  };
}
