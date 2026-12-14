import type { NoteRegistryEntry, SyncAdapter, SyncDelta } from '../types';
import {
  type E2eeMeta,
  type EdgeDeviceInfo,
  type EdgePairApi,
  type VaultInfo,
  validateEdgeUrl,
} from './adapter';

export interface HttpSyncAdapterOptions {
  baseUrl: string;
  getToken?: () => Promise<string | null> | string | null;
  fetchImpl?: typeof fetch;
}

interface PullResponse {
  updates: SyncDelta[];
  registry: NoteRegistryEntry[];
  latestSeq: number;
  hasMore?: boolean;
}

interface PushResponse {
  ackIds: string[];
  latestSeq: number;
}

export const MAX_PUSH_BATCH_UPDATES = 500;
export const MAX_PUSH_BATCH_BYTES = 1_572_864; // 1.5 MiB

export interface PushBatch {
  updates: SyncDelta[];
  registry: NoteRegistryEntry[];
}

const utf8Encoder = new TextEncoder();
const EMPTY_PUSH_ENVELOPE_BYTES = utf8Encoder.encode(
  JSON.stringify({ updates: [], registry: [] }),
).byteLength;

function jsonByteLength(value: unknown): number {
  return utf8Encoder.encode(JSON.stringify(value)).byteLength;
}

/**
 * Splits push updates and registry entries into sequential batches capped at
 * `maxUpdates` items and `maxBytes` serialized JSON payload bytes.
 * A single oversize update is emitted alone in its own batch.
 * Registry entries are attached to the first batch containing their note,
 * or to the first batch if no update references them.
 */
export function chunkPushBatches(
  updates: readonly SyncDelta[],
  registry: readonly NoteRegistryEntry[],
  maxUpdates = MAX_PUSH_BATCH_UPDATES,
  maxBytes = MAX_PUSH_BATCH_BYTES,
): PushBatch[] {
  if (updates.length === 0 && registry.length === 0) {
    return [];
  }

  const pendingRegistry = new Map<string, NoteRegistryEntry>();
  for (const entry of registry) {
    pendingRegistry.set(entry.id, entry);
  }

  const batches: PushBatch[] = [];
  let curUpdates: SyncDelta[] = [];
  let curRegistry: NoteRegistryEntry[] = [];
  let curBytes = EMPTY_PUSH_ENVELOPE_BYTES;

  const flushCurrent = (): void => {
    if (curUpdates.length === 0 && curRegistry.length === 0) {
      return;
    }
    batches.push({ updates: curUpdates, registry: curRegistry });
    curUpdates = [];
    curRegistry = [];
    curBytes = EMPTY_PUSH_ENVELOPE_BYTES;
  };

  for (const delta of updates) {
    const entry = pendingRegistry.get(delta.noteId);
    const deltaCost = jsonByteLength(delta) + (curUpdates.length > 0 ? 1 : 0);
    const entryCost = entry ? jsonByteLength(entry) + (curRegistry.length > 0 ? 1 : 0) : 0;

    const wouldExceedCount =
      curUpdates.length + 1 > maxUpdates ||
      curRegistry.length + (entry ? 1 : 0) > maxUpdates;
    const wouldExceedBytes = curBytes + deltaCost + entryCost > maxBytes;

    if (curUpdates.length > 0 && (wouldExceedCount || wouldExceedBytes)) {
      flushCurrent();
    }

    const freshDeltaCost = jsonByteLength(delta) + (curUpdates.length > 0 ? 1 : 0);
    const freshEntryCost = entry ? jsonByteLength(entry) + (curRegistry.length > 0 ? 1 : 0) : 0;
    curUpdates.push(delta);
    if (entry) {
      curRegistry.push(entry);
      pendingRegistry.delete(delta.noteId);
    }
    curBytes += freshDeltaCost + freshEntryCost;
  }

  flushCurrent();

  if (pendingRegistry.size > 0) {
    const firstBatch = batches[0];
    let firstBytes = firstBatch ? jsonByteLength(firstBatch) : 0;

    for (const entry of pendingRegistry.values()) {
      const entryRawBytes = jsonByteLength(entry);
      if (firstBatch) {
        const comma = firstBatch.registry.length > 0 ? 1 : 0;
        if (
          firstBatch.registry.length + 1 <= maxUpdates &&
          firstBytes + entryRawBytes + comma <= maxBytes
        ) {
          firstBatch.registry.push(entry);
          firstBytes += entryRawBytes + comma;
          continue;
        }
      }

      const comma = curRegistry.length > 0 ? 1 : 0;
      if (
        curRegistry.length > 0 &&
        (curRegistry.length + 1 > maxUpdates || curBytes + entryRawBytes + comma > maxBytes)
      ) {
        flushCurrent();
      }
      const freshComma = curRegistry.length > 0 ? 1 : 0;
      curRegistry.push(entry);
      curBytes += entryRawBytes + freshComma;
    }

    flushCurrent();
  }

  return batches;
}

export class HttpSyncError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpSyncError';
    this.status = status;
  }
}

/**
 * SyncAdapter and EdgePairApi client for Pebble's Hono edge-api.
 */
export class HttpSyncAdapter implements SyncAdapter, EdgePairApi {
  readonly name = 'edge-http';
  private readonly baseUrl: string;
  private readonly getToken: () => Promise<string | null> | string | null;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: HttpSyncAdapterOptions) {
    this.baseUrl = validateEdgeUrl(opts.baseUrl);
    this.getToken = opts.getToken ?? (() => null);
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async bootstrapCreate(
    bootstrapSecret: string,
    vaultId?: string,
  ): Promise<{ code: string; vaultId: string; expiresAt: string }> {
    const body = vaultId ? { vaultId } : {};
    return this.requestJson<{ code: string; vaultId: string; expiresAt: string }>(
      '/v1/pair/create',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bootstrap-Secret': bootstrapSecret,
        },
        body: JSON.stringify(body),
      },
      false,
    );
  }

  async createPairCode(): Promise<{ code: string; vaultId: string; expiresAt: string }> {
    return this.requestJson<{ code: string; vaultId: string; expiresAt: string }>(
      '/v1/pair/create',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      },
      true,
    );
  }

  async claimPairCode(
    code: string,
    deviceName: string,
  ): Promise<{ token: string; deviceId: string; vaultId: string; e2ee: E2eeMeta }> {
    return this.requestJson<{
      token: string;
      deviceId: string;
      vaultId: string;
      e2ee: E2eeMeta;
    }>(
      '/v1/pair/claim',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, deviceName }),
      },
      false,
    );
  }

  async listDevices(): Promise<EdgeDeviceInfo[]> {
    const res = await this.requestJson<{ devices: EdgeDeviceInfo[] }>(
      '/v1/pair/devices',
      { method: 'GET' },
      true,
    );
    return res.devices;
  }

  async revokeDevice(deviceId: string): Promise<void> {
    await this.requestJson<{ ok: boolean }>(
      '/v1/pair/revoke',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId }),
      },
      true,
    );
  }

  async getVault(): Promise<VaultInfo> {
    return this.requestJson<VaultInfo>('/v1/vault', { method: 'GET' }, true);
  }

  async setVaultE2ee(meta: E2eeMeta): Promise<void> {
    await this.requestJson<{ ok: boolean }>(
      '/v1/vault/e2ee',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(meta),
      },
      true,
    );
  }

  async pull(sinceSeq: number): Promise<{
    updates: SyncDelta[];
    registry: NoteRegistryEntry[];
    latestSeq: number;
  }> {
    let cursor = sinceSeq;
    const allUpdates: SyncDelta[] = [];
    const registryMap = new Map<string, NoteRegistryEntry>();

    while (true) {
      const page = await this.requestJson<PullResponse>(
        `/v1/sync/pull?sinceSeq=${encodeURIComponent(String(cursor))}`,
        { method: 'GET' },
        true,
      );

      for (const delta of page.updates) {
        allUpdates.push(delta);
      }
      for (const entry of page.registry) {
        registryMap.set(entry.id, entry);
      }

      const nextSeq = Number(page.latestSeq);
      if (Number.isFinite(nextSeq) && nextSeq > cursor) {
        cursor = nextSeq;
      }

      if (!page.hasMore) {
        break;
      }
    }

    return {
      updates: allUpdates,
      registry: [...registryMap.values()],
      latestSeq: cursor,
    };
  }

  async push(
    updates: SyncDelta[],
    registry: NoteRegistryEntry[],
  ): Promise<{ ackIds: string[]; latestSeq: number }> {
    const batches = chunkPushBatches(updates, registry);
    if (batches.length === 0) {
      return { ackIds: [], latestSeq: 0 };
    }

    const allAckIds: string[] = [];
    let latestSeq = 0;

    for (const batch of batches) {
      const res = await this.requestJson<PushResponse>(
        '/v1/sync/push',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ updates: batch.updates, registry: batch.registry }),
        },
        true,
      );
      allAckIds.push(...res.ackIds);
      const seq = Number(res.latestSeq);
      if (Number.isFinite(seq) && seq > latestSeq) {
        latestSeq = seq;
      }
    }

    return {
      ackIds: allAckIds,
      latestSeq,
    };
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs: number; message?: string }> {
    const start = Date.now();
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/v1/health`, { method: 'GET' });
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        return { ok: false, latencyMs, message: `HTTP ${res.status}` };
      }
      return { ok: true, latencyMs };
    } catch (err) {
      const latencyMs = Date.now() - start;
      return {
        ok: false,
        latencyMs,
        message: err instanceof Error ? err.message : 'Health check failed',
      };
    }
  }

  private async requestJson<T>(
    path: string,
    init: RequestInit,
    requireAuth: boolean,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (requireAuth) {
      const token = await this.getToken();
      if (!token) {
        throw new HttpSyncError(401, 'Missing sync bearer token');
      }
      headers.set('Authorization', `Bearer ${token}`);
    }

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const text = await res.text();
        if (text) {
          const parsed = JSON.parse(text) as { error?: string };
          detail = parsed.error ? `${detail}: ${parsed.error}` : `${detail}: ${text.slice(0, 200)}`;
        }
      } catch {
        // Ignore parse failures and keep HTTP status detail
      }
      throw new HttpSyncError(res.status, detail);
    }

    return (await res.json()) as T;
  }
}
