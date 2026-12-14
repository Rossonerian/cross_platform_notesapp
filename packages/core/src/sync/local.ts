import type { NoteRegistryEntry, SyncAdapter, SyncDelta } from '../types';

/**
 * No-op SyncAdapter used when sync is disabled (local-only mode).
 */
export class LocalSyncAdapter implements SyncAdapter {
  readonly name = 'local';

  async pull(_sinceSeq: number): Promise<{
    updates: SyncDelta[];
    registry: NoteRegistryEntry[];
    latestSeq: number;
  }> {
    return { updates: [], registry: [], latestSeq: 0 };
  }

  async push(
    _updates: SyncDelta[],
    _registry: NoteRegistryEntry[],
  ): Promise<{ ackIds: string[]; latestSeq: number }> {
    return { ackIds: [], latestSeq: 0 };
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs: number; message?: string }> {
    return { ok: true, latencyMs: 0, message: 'Local-only mode' };
  }
}
