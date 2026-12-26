import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  HttpSyncAdapter,
  HttpSyncError,
  MemoryDocStore,
  NEEDS_FULL_ENQUEUE_KV_KEY,
  SyncEngine,
  SyncTimeoutError,
  bytesToBase64,
  toRegistryEntry,
  type E2eeMeta,
  type NoteMeta,
  type NoteRegistryEntry,
  type SyncAdapter,
  type SyncDelta,
  type SyncStatus,
  type VaultInfo,
  type VaultMetaAdapter,
} from '../src/index';

interface FakePushResult {
  rejected?: Array<{ noteId: string; reason: string }>;
}

interface FakeSyncServerOptions {
  maxPushBytes?: number;
  onGetVault?: () => Promise<void> | void;
  onSetVaultE2ee?: (meta: E2eeMeta) => Promise<void> | void;
  onPull?: (sinceSeq: number) => Promise<void> | void;
  onPush?: (
    updates: SyncDelta[],
    registry: NoteRegistryEntry[],
  ) => Promise<FakePushResult | void> | FakePushResult | void;
}

class FakeSyncServer implements SyncAdapter, VaultMetaAdapter {
  readonly name = 'fake-remote';
  readonly maxPushBytes?: number;

  private seq = 0;
  private rows: SyncDelta[] = [];
  private readonly registry = new Map<string, NoteRegistryEntry>();
  private e2ee: E2eeMeta = {
    enabled: false,
    kdfSalt: null,
    kdfIterations: null,
    keyCheck: null,
  };
  private readonly seenClientUpdateIds = new Set<string>();

  onGetVault?: () => Promise<void> | void;
  onSetVaultE2ee?: (meta: E2eeMeta) => Promise<void> | void;
  onPull?: (sinceSeq: number) => Promise<void> | void;
  onPush?: (
    updates: SyncDelta[],
    registry: NoteRegistryEntry[],
  ) => Promise<FakePushResult | void> | FakePushResult | void;

  constructor(opts: FakeSyncServerOptions = {}) {
    if (opts.maxPushBytes !== undefined) {
      this.maxPushBytes = opts.maxPushBytes;
    }
    this.onGetVault = opts.onGetVault;
    this.onSetVaultE2ee = opts.onSetVaultE2ee;
    this.onPull = opts.onPull;
    this.onPush = opts.onPush;
  }

  async getVault(): Promise<VaultInfo> {
    await this.onGetVault?.();
    return {
      vaultId: 'vault-1',
      e2ee: { ...this.e2ee },
    };
  }

  async setVaultE2ee(meta: E2eeMeta): Promise<void> {
    await this.onSetVaultE2ee?.(meta);
    if (this.e2ee.enabled) {
      if (meta.enabled && this.e2ee.keyCheck === meta.keyCheck) {
        return;
      }
      throw new HttpSyncError(409, 'Encryption is already on for this vault');
    }
    this.e2ee = { ...meta };
  }

  async pull(sinceSeq: number): Promise<{
    updates: SyncDelta[];
    registry: NoteRegistryEntry[];
    latestSeq: number;
  }> {
    await this.onPull?.(sinceSeq);
    const updates = this.rows
      .filter((r) => (r.seq ?? 0) > sinceSeq)
      .map((r) => ({ ...r }));
    const latestSeq = updates.reduce((acc, u) => Math.max(acc, u.seq ?? 0), sinceSeq);
    return {
      updates,
      registry: [...this.registry.values()].map((e) => ({ ...e })),
      latestSeq,
    };
  }

  async push(
    updates: SyncDelta[],
    registry: NoteRegistryEntry[],
  ): Promise<{
    ackIds: string[];
    latestSeq: number;
    rejected?: Array<{ noteId: string; reason: string }>;
  }> {
    const hookRes = await this.onPush?.(updates, registry);
    if (this.e2ee.enabled) {
      const hasPlainUpdate = updates.some((u) => !u.encrypted);
      const hasPlainIndex = registry.some((r) => r.plainIndex !== undefined);
      if (hasPlainUpdate || hasPlainIndex) {
        throw new HttpSyncError(409, 'Unencrypted updates are rejected when E2EE is enabled');
      }
    }

    const rejected = hookRes?.rejected ?? [];
    const rejectedIds = new Set(rejected.map((r) => r.noteId));

    for (const entry of registry) {
      if (!rejectedIds.has(entry.id)) {
        this.registry.set(entry.id, { ...entry });
      }
    }

    const ackIds: string[] = [];
    for (const u of updates) {
      if (rejectedIds.has(u.noteId)) {
        continue;
      }
      ackIds.push(u.clientUpdateId);
      if (this.seenClientUpdateIds.has(u.clientUpdateId)) {
        continue;
      }
      this.seenClientUpdateIds.add(u.clientUpdateId);
      const newSeq = ++this.seq;
      this.rows.push({ ...u, seq: newSeq });

      if (u.isSnapshot && typeof u.compactUpToSeq === 'number') {
        const compactUpTo = u.compactUpToSeq;
        this.rows = this.rows.filter((r) => {
          if (r.noteId !== u.noteId) {
            return true;
          }
          const rSeq = r.seq ?? 0;
          if (rSeq <= compactUpTo && rSeq < newSeq) {
            return false;
          }
          if (u.encrypted && !r.encrypted && rSeq < newSeq) {
            return false;
          }
          return true;
        });
      }
    }

    return {
      ackIds,
      latestSeq: this.seq,
      ...(rejected.length > 0 ? { rejected } : {}),
    };
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs: number; message?: string }> {
    return { ok: true, latencyMs: 1 };
  }

  getRows(): readonly SyncDelta[] {
    return this.rows;
  }

  getRegistry(): NoteRegistryEntry[] {
    return [...this.registry.values()];
  }

  setRegistryDirect(entry: NoteRegistryEntry): void {
    this.registry.set(entry.id, { ...entry });
  }

  getE2ee(): E2eeMeta {
    return { ...this.e2ee };
  }
}

function makeNoteMeta(id: string, title = 'Note'): NoteMeta {
  return {
    id,
    kind: 'note',
    title,
    excerpt: '',
    tags: [],
    links: [],
    pinned: false,
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
  };
}

function makeDocHarness(store = new MemoryDocStore()) {
  const docs = new Map<string, Y.Doc>();
  const metas = new Map<string, NoteMeta>();

  const writeNote = (id: string, text: string, title = id): Uint8Array => {
    let doc = docs.get(id);
    if (!doc) {
      doc = new Y.Doc();
      docs.set(id, doc);
    }
    let lastUpdate: Uint8Array = new Uint8Array(0);
    const handler = (u: Uint8Array) => {
      lastUpdate = u;
    };
    doc.on('update', handler);
    doc.getText('body').insert(doc.getText('body').length, text);
    doc.off('update', handler);
    metas.set(id, makeNoteMeta(id, title));
    return lastUpdate;
  };

  const applyRemoteUpdate = (noteId: string, bytes: Uint8Array): void => {
    let doc = docs.get(noteId);
    if (!doc) {
      doc = new Y.Doc();
      docs.set(noteId, doc);
    }
    Y.applyUpdate(doc, bytes);
    if (!metas.has(noteId)) {
      metas.set(noteId, makeNoteMeta(noteId, noteId));
    }
  };

  const loadDocSnapshot = async (noteId: string): Promise<Uint8Array | null> => {
    const doc = docs.get(noteId);
    return doc ? Y.encodeStateAsUpdate(doc) : null;
  };

  const getRegistryEntry = async (
    noteId: string,
    encrypted: boolean,
  ): Promise<NoteRegistryEntry | null> => {
    const meta = metas.get(noteId);
    return meta ? toRegistryEntry(meta, encrypted) : null;
  };

  const listKnownDocIds = async (): Promise<string[]> => [...docs.keys()];

  const readText = (noteId: string): string => docs.get(noteId)?.getText('body').toString() ?? '';

  return {
    store,
    docs,
    metas,
    writeNote,
    applyRemoteUpdate,
    loadDocSnapshot,
    getRegistryEntry,
    listKnownDocIds,
    readText,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('sync safety', () => {
  it('hanging fetch rejects within the timeout limit', async () => {
    const adapter = new HttpSyncAdapter({
      baseUrl: 'https://sync.example.com',
      getToken: () => 'tok',
      fetchImpl: () => new Promise<Response>(() => {}),
      requestTimeoutMs: 25,
    });

    await expect(adapter.pull(0)).rejects.toThrow(SyncTimeoutError);
  });

  it('hanging response body rejects within the timeout limit', async () => {
    const adapter = new HttpSyncAdapter({
      baseUrl: 'https://sync.example.com',
      getToken: () => 'tok',
      fetchImpl: async () =>
        new Response(
          new ReadableStream({
            start() {},
          }),
          { status: 200 },
        ),
      requestTimeoutMs: 25,
    });

    await expect(adapter.pull(0)).rejects.toThrow(SyncTimeoutError);
  });

  it('stops when the server keeps announcing more without moving forward', async () => {
    const adapter = new HttpSyncAdapter({
      baseUrl: 'https://sync.example.com',
      getToken: () => 'tok',
      fetchImpl: async () =>
        new Response(JSON.stringify({ updates: [], registry: [], latestSeq: 0, hasMore: true })),
    });

    await expect(adapter.pull(0)).rejects.toThrow('same page again');
  });

  it('a damaged queue on an empty vault is repaired once', async () => {
    const harness = makeDocHarness();
    await harness.store.kv.set('sync:outbox:v1', '{damaged-json');
    const engine = new SyncEngine({
      store: harness.store,
      adapter: new FakeSyncServer(),
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    await engine.syncNow();

    expect(await harness.store.kv.get('sync:outbox:v1')).toBe('{}');
    expect(await harness.store.kv.get(NEEDS_FULL_ENQUEUE_KV_KEY)).toBe('');
    engine.dispose();
  });

  it('a push answered after dispose leaves no stored sync state', async () => {
    const harness = makeDocHarness();
    const update = harness.writeNote('n1', 'Text', 'Text');
    const server = new FakeSyncServer();
    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      debounceMs: 60_000,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });
    server.onPush = async () => {
      engine.dispose();
      await harness.store.kv.set('sync:note-update-counts', '');
    };

    await engine.enqueueLocalUpdate('n1', update);
    await expect(engine.syncNow()).rejects.toThrow('Sync was stopped');

    expect(await harness.store.kv.get('sync:note-update-counts')).toBe('');
  });

  it('damaged queue triggers full enqueue and sends everything in the same cycle', async () => {
    const harness = makeDocHarness();
    harness.writeNote('n1', 'Alpha', 'Alpha');
    harness.writeNote('n2', 'Beta', 'Beta');
    await harness.store.kv.set('sync:outbox:v1', '{damaged-json');

    const server = new FakeSyncServer();
    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    await engine.syncNow();

    expect(await harness.store.kv.get(NEEDS_FULL_ENQUEUE_KV_KEY)).toBe('');
    const pushedIds = server.getRows().map((r) => r.noteId).sort();
    expect(pushedIds).toEqual(['n1', 'n2']);
    engine.dispose();
  });

  it('one undecodable outbox entry does not block others and recovers via full enqueue', async () => {
    const harness = makeDocHarness();
    harness.writeNote('badNote', 'Recovered content', 'Bad');
    const goodUpdate = harness.writeNote('goodNote', 'Good content', 'Good');
    await harness.store.kv.set(
      'sync:outbox:v1',
      JSON.stringify({
        badNote: ['!!!not-base64!!!'],
        goodNote: [bytesToBase64(goodUpdate)],
      }),
    );

    const server = new FakeSyncServer();
    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    await engine.syncNow();

    const pushedIds = server.getRows().map((r) => r.noteId).sort();
    expect(pushedIds).toEqual(['badNote', 'goodNote']);
    engine.dispose();
  });

  it('skips too-large note, sends others, sets error status with title, and skips onSyncSuccess', async () => {
    const harness = makeDocHarness();
    const bigUpdate = harness.writeNote('big', 'x'.repeat(1_700_000), 'Big Note');
    const smallUpdate = harness.writeNote('small', 'hello', 'Small Note');

    const server = new FakeSyncServer({ maxPushBytes: 2 * 1024 * 1024 });
    const statuses: Array<{ status: SyncStatus; error?: string | null }> = [];
    const onSyncSuccess = vi.fn();

    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      debounceMs: 60_000,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
      onStatusChange: (status, error) => statuses.push({ status, error }),
      onSyncSuccess,
    });

    await engine.enqueueLocalUpdate('big', bigUpdate);
    await engine.enqueueLocalUpdate('small', smallUpdate);
    await engine.syncNow();

    expect(onSyncSuccess).not.toHaveBeenCalled();
    expect(engine.getStatus()).toBe('error');
    const lastStatus = statuses[statuses.length - 1];
    expect(lastStatus?.error).toBe(
      '"Big Note" is too large to sync and stays on this device only. Split it into smaller notes.',
    );

    const serverIds = server.getRows().map((r) => r.noteId);
    expect(serverIds).toEqual(['small']);
    engine.dispose();
  });

  it('falls back to normal queued delta when compaction snapshot exceeds maxPushBytes', async () => {
    const harness = makeDocHarness();
    // Build a large snapshot, then a tiny incremental edit
    harness.writeNote('n1', 'x'.repeat(6000), 'Growing Note');
    const smallDelta = harness.writeNote('n1', '!', 'Growing Note');
    await harness.store.kv.set('sync:note-update-counts', JSON.stringify({ n1: 101 }));

    const server = new FakeSyncServer({ maxPushBytes: 4096 });
    const onSyncSuccess = vi.fn();
    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      debounceMs: 60_000,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
      onSyncSuccess,
    });

    await engine.enqueueLocalUpdate('n1', smallDelta);
    await engine.syncNow();

    expect(onSyncSuccess).toHaveBeenCalledTimes(1);
    expect(engine.getStatus()).toBe('synced');
    expect(server.getRows()).toHaveLength(1);
    expect(server.getRows()[0]?.isSnapshot).toBeUndefined();
    engine.dispose();
  });

  it('handles server rejected notes without blocking accepted notes', async () => {
    const harness = makeDocHarness();
    const u1 = harness.writeNote('n1', 'First', 'First');
    const u2 = harness.writeNote('n2', 'Second', 'Second');

    const server = new FakeSyncServer({
      onPush: () => ({
        rejected: [{ noteId: 'n1', reason: 'forbidden' }],
      }),
    });

    let lastError: string | null | undefined = null;
    const onSyncSuccess = vi.fn();
    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      debounceMs: 60_000,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
      onStatusChange: (_s, err) => {
        lastError = err;
      },
      onSyncSuccess,
    });

    await engine.enqueueLocalUpdate('n1', u1);
    await engine.enqueueLocalUpdate('n2', u2);
    await engine.syncNow();

    expect(onSyncSuccess).not.toHaveBeenCalled();
    expect(engine.getStatus()).toBe('error');
    expect(lastError).toBe('The sync server did not accept 1 note. It stays on this device only.');
    expect(server.getRows().map((r) => r.noteId)).toEqual(['n2']);
    engine.dispose();
  });

  it('recovers when encryption is interrupted before setVaultE2ee is answered', async () => {
    const harness = makeDocHarness();
    harness.writeNote('n1', 'Secret 1', 'Secret 1');
    harness.writeNote('n2', 'Secret 2', 'Secret 2');

    let failSetVault = true;
    const server = new FakeSyncServer({
      onSetVaultE2ee: () => {
        if (failSetVault) {
          failSetVault = false;
          throw new Error('Network dropped before setVaultE2ee');
        }
      },
    });

    const engine1 = new SyncEngine({
      store: harness.store,
      adapter: server,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    const recovery = await engine1.enableE2ee('vault-pass');
    expect(JSON.parse(recovery)).toMatchObject({ v: 1 });
    expect(engine1.getStatus()).toBe('error');
    expect(server.getE2ee().enabled).toBe(false);
    engine1.dispose();

    // New engine on the same store unlocks and finishes migration
    const engine2 = new SyncEngine({
      store: harness.store,
      adapter: server,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });
    await engine2.unlockE2ee('vault-pass');
    await engine2.syncNow();

    expect(server.getE2ee().enabled).toBe(true);
    expect(server.getRows().every((r) => r.encrypted)).toBe(true);
    expect(server.getRegistry().every((r) => r.plainIndex === undefined)).toBe(true);
    expect(await harness.store.kv.get('sync:e2ee:pending')).toBe('');
    engine2.dispose();

    // Second fresh device can sync and read decrypted content
    const device2 = makeDocHarness();
    const engineDevice2 = new SyncEngine({
      store: device2.store,
      adapter: server,
      applyRemoteUpdate: device2.applyRemoteUpdate,
      loadDocSnapshot: device2.loadDocSnapshot,
      getRegistryEntry: device2.getRegistryEntry,
      listKnownDocIds: device2.listKnownDocIds,
    });
    await engineDevice2.unlockE2ee('vault-pass');
    await engineDevice2.syncNow();
    expect(device2.readText('n1')).toBe('Secret 1');
    expect(device2.readText('n2')).toBe('Secret 2');
    engineDevice2.dispose();
  }, 60_000);

  it('recovers when encryption is interrupted after setVaultE2ee but before snapshots', async () => {
    const harness = makeDocHarness();
    const u1 = harness.writeNote('n1', 'Before switch', 'Title 1');

    const server = new FakeSyncServer();
    // Pre-existing plaintext row and orphan registry entry with plainIndex
    await server.push(
      [
        {
          clientUpdateId: 'old-plain',
          noteId: 'n1',
          clientId: 'dev-0',
          payloadB64: bytesToBase64(u1),
          encrypted: false,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      [toRegistryEntry(makeNoteMeta('n1', 'Title 1'), false)],
    );
    server.setRegistryDirect(toRegistryEntry(makeNoteMeta('orphan', 'Orphan Title'), false));

    let failSnapshotPush = true;
    server.onPush = (updates) => {
      if (failSnapshotPush && updates.some((u) => u.isSnapshot)) {
        failSnapshotPush = false;
        throw new Error('Offline before snapshots');
      }
    };

    const engine1 = new SyncEngine({
      store: harness.store,
      adapter: server,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    const recovery = await engine1.enableE2ee('vault-pass');
    expect(JSON.parse(recovery)).toMatchObject({ v: 1 });
    expect(server.getE2ee().enabled).toBe(true);
    engine1.dispose();

    const engine2 = new SyncEngine({
      store: harness.store,
      adapter: server,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });
    await engine2.unlockE2ee('vault-pass');
    await engine2.syncNow();

    expect(server.getRows().every((r) => r.encrypted)).toBe(true);
    expect(server.getRegistry().every((r) => r.plainIndex === undefined)).toBe(true);
    expect(await harness.store.kv.get('sync:e2ee:pending')).toBe('');
    engine2.dispose();
  }, 60_000);

  it('recovers when encryption is interrupted after the first of two batches', async () => {
    const harness = makeDocHarness();
    // Two ~900 KB notes produce 2 batches under MAX_PUSH_BATCH_BYTES (1.5 MiB)
    const bigA = 'A'.repeat(900_000);
    const bigB = 'B'.repeat(900_000);
    harness.writeNote('n1', bigA, 'Big A');
    harness.writeNote('n2', bigB, 'Big B');

    let snapshotBatchCount = 0;
    const server = new FakeSyncServer({
      onPush: (updates) => {
        if (updates.some((u) => u.isSnapshot)) {
          snapshotBatchCount += 1;
          if (snapshotBatchCount === 2) {
            throw new Error('Failed on batch 2');
          }
        }
      },
    });

    const engine1 = new SyncEngine({
      store: harness.store,
      adapter: server,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    const recovery = await engine1.enableE2ee('vault-pass');
    expect(JSON.parse(recovery)).toMatchObject({ v: 1 });
    expect(server.getRows()).toHaveLength(1);
    const pendingRaw = await harness.store.kv.get('sync:e2ee:pending');
    expect(pendingRaw).toBeTruthy();
    const pendingParsed = JSON.parse(pendingRaw!) as { remaining: string[] };
    expect(pendingParsed.remaining).toEqual(['n2']);
    engine1.dispose();

    const engine2 = new SyncEngine({
      store: harness.store,
      adapter: server,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });
    await engine2.unlockE2ee('vault-pass');
    await engine2.syncNow();

    expect(server.getRows()).toHaveLength(2);
    expect(server.getRows().every((r) => r.encrypted)).toBe(true);
    expect(await harness.store.kv.get('sync:e2ee:pending')).toBe('');
    engine2.dispose();

    const device2 = makeDocHarness();
    const engineDevice2 = new SyncEngine({
      store: device2.store,
      adapter: server,
      applyRemoteUpdate: device2.applyRemoteUpdate,
      loadDocSnapshot: device2.loadDocSnapshot,
      getRegistryEntry: device2.getRegistryEntry,
      listKnownDocIds: device2.listKnownDocIds,
    });
    await engineDevice2.unlockE2ee('vault-pass');
    await engineDevice2.syncNow();
    expect(device2.readText('n1')).toBe(bigA);
    expect(device2.readText('n2')).toBe(bigB);
    engineDevice2.dispose();
  }, 60_000);

  it('preserves plaintext pushed by another device just before the encryption switch', async () => {
    const harness = makeDocHarness();
    harness.writeNote('n1', 'Local note', 'Local');

    const deviceBDoc = new Y.Doc();
    deviceBDoc.getText('body').insert(0, 'Last-second plaintext from B');
    const deviceBUpdate = Y.encodeStateAsUpdate(deviceBDoc);

    const server = new FakeSyncServer();
    server.onSetVaultE2ee = async () => {
      // Simulate Device B pushing plaintext right before setVaultE2ee enables E2EE
      await server.push(
        [
          {
            clientUpdateId: 'b-plain-1',
            noteId: 'n2',
            clientId: 'device-b',
            payloadB64: bytesToBase64(deviceBUpdate),
            encrypted: false,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
        [toRegistryEntry(makeNoteMeta('n2', 'From B'), false)],
      );
    };

    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    await engine.enableE2ee('vault-pass');

    expect(harness.readText('n2')).toBe('Last-second plaintext from B');
    expect(server.getRows().every((r) => r.encrypted)).toBe(true);
    expect(server.getRows().map((r) => r.noteId).sort()).toEqual(['n1', 'n2']);
    engine.dispose();
  }, 60_000);

  it('refuses encryption settings without a key check and keeps the stored ones', async () => {
    const harness = makeDocHarness();
    const stored = JSON.stringify({
      enabled: true,
      kdfSalt: bytesToBase64(new Uint8Array(16).fill(1)),
      kdfIterations: 600_000,
      keyCheck: 'stored-check',
    });
    await harness.store.kv.set('sync:e2ee:meta', stored);
    const server = new FakeSyncServer();
    await server.setVaultE2ee({
      enabled: true,
      kdfSalt: bytesToBase64(new Uint8Array(16).fill(2)),
      kdfIterations: 600_000,
      keyCheck: null,
    });
    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      retryBaseMs: 600_000,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    await engine.syncNow();
    expect(engine.getStatus()).toBe('locked');
    await expect(engine.unlockE2ee('any passphrase')).rejects.toThrow(
      'incomplete encryption settings',
    );
    expect(engine.isUnlocked()).toBe(false);
    expect(await harness.store.kv.get('sync:e2ee:meta')).toBe(stored);
    engine.dispose();
  });

  it('keeps a note pending when the server rejects its encrypted copy', async () => {
    const harness = makeDocHarness();
    const update = harness.writeNote('n1', 'Readable', 'Readable');
    const server = new FakeSyncServer();
    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      debounceMs: 60_000,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });
    await engine.enqueueLocalUpdate('n1', update);
    await engine.syncNow();
    expect(server.getRows().some((r) => !r.encrypted)).toBe(true);

    server.onPush = () => ({ rejected: [{ noteId: 'n1', reason: 'invalid' }] });
    await engine.enableE2ee('vault-pass');
    expect(engine.getStatus()).toBe('error');
    expect(await harness.store.kv.get('sync:e2ee:pending')).toContain('n1');

    server.onPush = undefined;
    await engine.syncNow();
    expect(server.getRows().every((r) => r.encrypted)).toBe(true);
    expect(await harness.store.kv.get('sync:e2ee:pending')).toBe('');
    engine.dispose();
  }, 60_000);

  it('losing the encryption race to another device (409) leaves this device locked with nothing lost', async () => {
    const harness = makeDocHarness();
    harness.writeNote('n1', 'Unsynced local note', 'Local');

    // Device B enables E2EE first
    const server = new FakeSyncServer();
    const deviceB = makeDocHarness();
    const engineB = new SyncEngine({
      store: deviceB.store,
      adapter: server,
      applyRemoteUpdate: deviceB.applyRemoteUpdate,
      loadDocSnapshot: deviceB.loadDocSnapshot,
      getRegistryEntry: deviceB.getRegistryEntry,
      listKnownDocIds: deviceB.listKnownDocIds,
    });
    await engineB.enableE2ee('pass-B');
    engineB.dispose();

    // Device A tries to enable E2EE with a different passphrase -> gets rejected with 409
    const engineA = new SyncEngine({
      store: harness.store,
      adapter: server,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    await expect(engineA.enableE2ee('pass-A')).rejects.toThrow(
      'Encryption is already on for this vault. Unlock it with its passphrase instead.',
    );
    expect(harness.readText('n1')).toBe('Unsynced local note');

    // Also test losing the race during a resumed local pending migration (setVaultE2ee 409 -> locked)
    await harness.store.kv.set(
      'sync:e2ee:pending',
      JSON.stringify({ remaining: null }),
    );
    await harness.store.kv.set(
      'sync:e2ee:meta',
      JSON.stringify({
        enabled: true,
        kdfSalt: bytesToBase64(new Uint8Array(16).fill(9)),
        kdfIterations: 600_000,
        keyCheck: 'different-check',
      }),
    );
    const dummyKey = await globalThis.crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt'],
    );
    engineA.setE2eeKey(dummyKey, true);
    await engineA.syncNow();

    expect(engineA.getStatus()).toBe('locked');
    expect(engineA.isUnlocked()).toBe(false);
    expect(await harness.store.kv.get('sync:e2ee:pending')).toBe('');
    expect(await harness.store.kv.get(NEEDS_FULL_ENQUEUE_KV_KEY)).toBe('1');
    expect(harness.readText('n1')).toBe('Unsynced local note');
    engineA.dispose();
  }, 60_000);

  it('retries with exponential backoff and resets after success; skips retry on 4xx', async () => {
    vi.useFakeTimers();
    const harness = makeDocHarness();

    let pullCalls = 0;
    let mode: '500' | '400' | 'ok' = '500';
    const server = new FakeSyncServer({
      onPull: () => {
        pullCalls += 1;
        if (mode === '500') {
          throw new HttpSyncError(500, 'Server error');
        }
        if (mode === '400') {
          throw new HttpSyncError(400, 'Bad request');
        }
      },
    });

    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      retryBaseMs: 5_000,
      retryMaxMs: 20_000,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    await expect(engine.syncNow()).rejects.toThrow('Server error');
    expect(pullCalls).toBe(1);

    // 1st retry at 5s
    await vi.advanceTimersByTimeAsync(4_999);
    expect(pullCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(pullCalls).toBe(2);

    // 2nd retry at 10s
    await vi.advanceTimersByTimeAsync(9_999);
    expect(pullCalls).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(pullCalls).toBe(3);

    // 3rd retry capped at 20s
    await vi.advanceTimersByTimeAsync(19_999);
    expect(pullCalls).toBe(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(pullCalls).toBe(4);

    // Next retry succeeds and resets backoff
    mode = 'ok';
    await vi.advanceTimersByTimeAsync(20_000);
    expect(pullCalls).toBe(5);
    expect(engine.getStatus()).toBe('synced');

    // Non-retryable 400 does not schedule a retry
    mode = '400';
    await expect(engine.syncNow()).rejects.toThrow('Bad request');
    expect(pullCalls).toBe(6);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pullCalls).toBe(6);

    engine.dispose();
  });

  it('dispose during a pull stops the cycle without applying updates, writing cursor, or pushing', async () => {
    const harness = makeDocHarness();
    const uLocal = harness.writeNote('local-1', 'Local edit', 'Local');

    const remoteDoc = new Y.Doc();
    remoteDoc.getText('body').insert(0, 'Remote edit');
    const uRemote = Y.encodeStateAsUpdate(remoteDoc);

    let markPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => {
      markPullStarted = resolve;
    });
    let releasePull!: () => void;
    const pullGate = new Promise<void>((resolve) => {
      releasePull = resolve;
    });

    const server = new FakeSyncServer({
      onPull: async () => {
        markPullStarted();
        await pullGate;
      },
    });
    // Put a remote update on server directly
    await server.push(
      [
        {
          clientUpdateId: 'r-1',
          noteId: 'remote-1',
          clientId: 'other',
          payloadB64: bytesToBase64(uRemote),
          encrypted: false,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      [],
    );

    const applySpy = vi.fn(harness.applyRemoteUpdate);
    const pushSpy = vi.spyOn(server, 'push');

    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      debounceMs: 60_000,
      applyRemoteUpdate: applySpy,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    await engine.enqueueLocalUpdate('local-1', uLocal);
    const syncPromise = engine.syncNow();

    await pullStarted;

    engine.dispose();
    releasePull();

    await expect(syncPromise).rejects.toThrow('Sync was stopped');
    expect(applySpy).not.toHaveBeenCalled();
    expect(await engine.getCursor()).toBe(0);
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it('edit whose debounce fires while a cycle is running schedules another sync after it ends', async () => {
    vi.useFakeTimers();
    const harness = makeDocHarness();
    const u1 = harness.writeNote('n1', 'First', 'First');

    let markFirstPushStarted!: () => void;
    const firstPushStarted = new Promise<void>((resolve) => {
      markFirstPushStarted = resolve;
    });
    let releaseFirstPush!: () => void;
    let blockPush = true;
    const firstPushGate = new Promise<void>((resolve) => {
      releaseFirstPush = resolve;
    });

    const server = new FakeSyncServer({
      onPush: async () => {
        if (blockPush) {
          blockPush = false;
          markFirstPushStarted();
          await firstPushGate;
        }
      },
    });

    const engine = new SyncEngine({
      store: harness.store,
      adapter: server,
      debounceMs: 50,
      applyRemoteUpdate: harness.applyRemoteUpdate,
      loadDocSnapshot: harness.loadDocSnapshot,
      getRegistryEntry: harness.getRegistryEntry,
      listKnownDocIds: harness.listKnownDocIds,
    });

    await engine.enqueueLocalUpdate('n1', u1);
    const firstSync = engine.syncNow();

    // Wait for the first push to block, then edit n2 and fire its debounce while cycle 1 is running
    await firstPushStarted;
    const u2 = harness.writeNote('n2', 'Second', 'Second');
    await engine.enqueueLocalUpdate('n2', u2);
    await vi.advanceTimersByTimeAsync(50);

    // Finish first cycle
    releaseFirstPush();
    await firstSync;
    expect(server.getRows().map((r) => r.noteId)).toEqual(['n1']);

    // Scheduled follow-up sync runs after debounceMs without another edit
    await vi.advanceTimersByTimeAsync(50);
    expect(server.getRows().map((r) => r.noteId).sort()).toEqual(['n1', 'n2']);
    engine.dispose();
  });
});
