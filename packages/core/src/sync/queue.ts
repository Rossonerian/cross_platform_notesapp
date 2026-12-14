import * as Y from 'yjs';
import type { DocStore } from '../store/docstore';
import { base64ToBytes, bytesToBase64 } from './codec';

const OUTBOX_KV_KEY = 'sync:outbox:v1';

type OutboxState = Record<string, string[]>;

export interface CollapsedOutboxItem {
  noteId: string;
  update: Uint8Array;
  count: number;
}

/**
 * Durable KV-backed outbox storing pending Yjs updates per noteId.
 * Consecutive updates for the same noteId are collapsed via Y.mergeUpdates before push.
 */
export class SyncOutbox {
  private readonly store: DocStore;
  private chain: Promise<void> = Promise.resolve();

  constructor(store: DocStore) {
    this.store = store;
  }

  enqueue(noteId: string, update: Uint8Array): Promise<void> {
    return this.serialized(async () => {
      const state = await this.readState();
      const list = state[noteId] ?? [];
      list.push(bytesToBase64(update));
      state[noteId] = list;
      await this.writeState(state);
    });
  }

  async peekCollapsed(): Promise<CollapsedOutboxItem[]> {
    let result: CollapsedOutboxItem[] = [];
    await this.serialized(async () => {
      const state = await this.readState();
      result = Object.entries(state)
        .filter(([, items]) => items.length > 0)
        .map(([noteId, items]) => {
          const decoded = items.map((b64) => base64ToBytes(b64));
          const merged =
            decoded.length === 1
              ? (decoded[0] ?? new Uint8Array(0))
              : Y.mergeUpdates(decoded);
          return {
            noteId,
            update: merged,
            count: items.length,
          };
        });
    });
    return result;
  }

  ackCounts(ackedCounts: Map<string, number>): Promise<void> {
    return this.serialized(async () => {
      if (ackedCounts.size === 0) {
        return;
      }
      const state = await this.readState();
      for (const [noteId, count] of ackedCounts.entries()) {
        const list = state[noteId];
        if (!list) {
          continue;
        }
        const remaining = list.slice(count);
        if (remaining.length === 0) {
          delete state[noteId];
        } else {
          state[noteId] = remaining;
        }
      }
      await this.writeState(state);
    });
  }

  clear(): Promise<void> {
    return this.serialized(async () => {
      await this.writeState({});
    });
  }

  async size(): Promise<number> {
    let total = 0;
    await this.serialized(async () => {
      const state = await this.readState();
      for (const items of Object.values(state)) {
        total += items.length;
      }
    });
    return total;
  }

  private serialized(fn: () => Promise<void>): Promise<void> {
    const next = this.chain.then(fn, fn);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async readState(): Promise<OutboxState> {
    const raw = await this.store.kv.get(OUTBOX_KV_KEY);
    if (!raw) {
      return {};
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      const out: OutboxState = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (Array.isArray(v)) {
          out[k] = v.filter((item): item is string => typeof item === 'string');
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private async writeState(state: OutboxState): Promise<void> {
    await this.store.kv.set(OUTBOX_KV_KEY, JSON.stringify(state));
  }
}
