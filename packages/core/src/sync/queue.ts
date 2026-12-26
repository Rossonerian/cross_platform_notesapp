import * as Y from 'yjs';
import type { DocStore } from '../store/docstore';
import { base64ToBytes, bytesToBase64 } from './codec';

const OUTBOX_KV_KEY = 'sync:outbox:v1';
export const NEEDS_FULL_ENQUEUE_KV_KEY = 'sync:needsFullEnqueue';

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
  private readonly pending = new Map<string, string[]>();

  constructor(store: DocStore) {
    this.store = store;
  }

  enqueue(noteId: string, update: Uint8Array): Promise<void> {
    const encoded = bytesToBase64(update);
    return this.serialized(async () => {
      const list = this.pending.get(noteId) ?? [];
      list.push(encoded);
      this.pending.set(noteId, list);
      await this.flushPendingLocked();
    });
  }

  flushPending(): Promise<void> {
    return this.serialized(async () => {
      await this.flushPendingLocked();
    });
  }

  async peekCollapsed(): Promise<CollapsedOutboxItem[]> {
    let result: CollapsedOutboxItem[] = [];
    await this.serialized(async () => {
      const state = await this.readCombinedState();
      const items: CollapsedOutboxItem[] = [];
      const badNoteIds: string[] = [];

      for (const [noteId, entries] of Object.entries(state)) {
        if (entries.length === 0) {
          continue;
        }
        try {
          const decoded = entries.map((b64) => base64ToBytes(b64));
          const merged =
            decoded.length === 1
              ? (decoded[0] ?? new Uint8Array(0))
              : Y.mergeUpdates(decoded);
          items.push({
            noteId,
            update: merged,
            count: entries.length,
          });
        } catch {
          badNoteIds.push(noteId);
        }
      }

      if (badNoteIds.length > 0) {
        await this.markNeedsFullEnqueue();
        const stored = await this.readState();
        let changed = false;
        for (const noteId of badNoteIds) {
          if (noteId in stored) {
            delete stored[noteId];
            changed = true;
          }
          this.pending.delete(noteId);
        }
        if (changed) {
          await this.writeState(stored);
        }
      }

      result = items;
    });
    return result;
  }

  ackCounts(ackedCounts: Map<string, number>): Promise<void> {
    return this.serialized(async () => {
      if (ackedCounts.size === 0) {
        return;
      }
      const state = await this.readState();
      const pendingAckTrim = new Map<string, number>();

      for (const [noteId, count] of ackedCounts.entries()) {
        if (count <= 0) {
          continue;
        }
        const list = state[noteId] ?? [];
        const kvRemoved = Math.min(list.length, count);
        const remaining = list.slice(kvRemoved);
        if (remaining.length === 0) {
          delete state[noteId];
        } else {
          state[noteId] = remaining;
        }
        const leftToAck = count - kvRemoved;
        if (leftToAck > 0) {
          pendingAckTrim.set(noteId, leftToAck);
        }
      }

      await this.writeState(state);

      for (const [noteId, trimCount] of pendingAckTrim.entries()) {
        const pendingList = this.pending.get(noteId);
        if (!pendingList) {
          continue;
        }
        const remainingPending = pendingList.slice(trimCount);
        if (remainingPending.length === 0) {
          this.pending.delete(noteId);
        } else {
          this.pending.set(noteId, remainingPending);
        }
      }
    });
  }

  clear(): Promise<void> {
    return this.serialized(async () => {
      await this.writeState({});
      this.pending.clear();
    });
  }

  async size(): Promise<number> {
    let total = 0;
    await this.serialized(async () => {
      const state = await this.readCombinedState();
      for (const items of Object.values(state)) {
        total += items.length;
      }
    });
    return total;
  }

  private async flushPendingLocked(): Promise<void> {
    if (this.pending.size === 0) {
      return;
    }
    const state = await this.readCombinedState();
    await this.writeState(state);
    this.pending.clear();
  }

  private async readCombinedState(): Promise<OutboxState> {
    const state = await this.readState();
    for (const [noteId, pendingList] of this.pending.entries()) {
      if (pendingList.length === 0) {
        continue;
      }
      const existing = state[noteId] ?? [];
      state[noteId] = [...existing, ...pendingList];
    }
    return state;
  }

  private serialized(fn: () => Promise<void>): Promise<void> {
    const next = this.chain.then(fn, fn);
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async markNeedsFullEnqueue(): Promise<void> {
    await this.store.kv.set(NEEDS_FULL_ENQUEUE_KV_KEY, '1');
  }

  private async readState(): Promise<OutboxState> {
    const raw = await this.store.kv.get(OUTBOX_KV_KEY);
    if (!raw) {
      return {};
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      await this.markNeedsFullEnqueue();
      await this.writeState({});
      return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      await this.markNeedsFullEnqueue();
      await this.writeState({});
      return {};
    }
    const out: OutboxState = {};
    let damaged = false;
    for (const [k, v] of Object.entries(parsed)) {
      if (!Array.isArray(v)) {
        damaged = true;
        continue;
      }
      const strings = v.filter((item): item is string => typeof item === 'string');
      if (strings.length !== v.length) {
        damaged = true;
      }
      if (strings.length > 0) {
        out[k] = strings;
      }
    }
    if (damaged) {
      await this.markNeedsFullEnqueue();
      await this.writeState(out);
    }
    return out;
  }

  private async writeState(state: OutboxState): Promise<void> {
    await this.store.kv.set(OUTBOX_KV_KEY, JSON.stringify(state));
  }
}
