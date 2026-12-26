import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  HttpSyncAdapter,
  LocalSyncAdapter,
  MemoryDocStore,
  PBKDF2_ITERATIONS,
  SupabaseAdapter,
  SyncEngine,
  SyncOutbox,
  bytesToBase64,
  bytesToPgHex,
  chunkPushBatches,
  decrypt,
  deriveKey,
  encrypt,
  generateSalt,
  pgHexToBytes,
  toRegistryEntry,
  validateEdgeUrl,
  validateKdfParams,
  type E2eeMeta,
  type NoteMeta,
  type NoteRegistryEntry,
  type SupabaseAuthStorage,
  type SyncAdapter,
  type SyncDelta,
  type SyncStatus,
  type VaultInfo,
  type VaultMetaAdapter,
} from '../src/index';

const createClientSpy = vi.fn();

vi.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => createClientSpy(...args),
}));

function makeNoteMeta(id: string, title = 'Note'): NoteMeta {
  return {
    id,
    kind: 'note',
    title,
    excerpt: '',
    tags: ['work'],
    links: [],
    pinned: false,
    archived: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
  };
}

function makeMemoryStorage(): SupabaseAuthStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

describe('validateEdgeUrl', () => {
  it('accepts https URLs and loopback http URLs', () => {
    expect(validateEdgeUrl('https://sync.pebble.app/')).toBe('https://sync.pebble.app');
    expect(validateEdgeUrl('http://localhost:8787')).toBe('http://localhost:8787');
    expect(validateEdgeUrl('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    expect(validateEdgeUrl('http://[::1]:8787')).toBe('http://[::1]:8787');
  });

  it('rejects non-https non-loopback URLs and invalid URLs', () => {
    expect(() => validateEdgeUrl('http://example.com')).toThrow();
    expect(() => validateEdgeUrl('ftp://sync.pebble.app')).toThrow();
    expect(() => validateEdgeUrl('')).toThrow();
    expect(() => validateEdgeUrl('not-a-url')).toThrow();
  });
});

describe('codec & crypto round-trips', () => {
  it('round-trips pgHex and AES-GCM encrypt/decrypt', async () => {
    const raw = new Uint8Array([0, 1, 15, 16, 127, 255]);
    const hex = bytesToPgHex(raw);
    expect(hex).toBe('\\x00010f107fff');
    expect(pgHexToBytes(hex)).toEqual(raw);

    const salt = generateSalt();
    const key = await deriveKey('correct-horse-battery-staple', salt, PBKDF2_ITERATIONS);
    const cipher = await encrypt(key, raw);
    const plain = await decrypt(key, cipher);
    expect(plain).toEqual(raw);
  });
});

describe('validateKdfParams', () => {
  it('enforces PBKDF2_ITERATIONS bounds and minimum 16-byte salt', () => {
    const validSalt = new Uint8Array(16).fill(1);
    expect(() => validateKdfParams(validSalt, PBKDF2_ITERATIONS)).not.toThrow();
    expect(() => validateKdfParams(validSalt, 5_000_000)).not.toThrow();

    expect(() => validateKdfParams(validSalt, 599_999)).toThrow();
    expect(() => validateKdfParams(validSalt, 5_000_001)).toThrow();
    expect(() => validateKdfParams(validSalt, 600_000.5)).toThrow();
    expect(() => validateKdfParams(new Uint8Array(15), PBKDF2_ITERATIONS)).toThrow();
  });
});

describe('SyncOutbox', () => {
  it('persists updates in KV and collapses consecutive updates per noteId via Y.mergeUpdates', async () => {
    const store = new MemoryDocStore();
    const outbox = new SyncOutbox(store);

    const doc = new Y.Doc();
    const updates: Uint8Array[] = [];
    doc.on('update', (u: Uint8Array) => updates.push(u));
    doc.getText('body').insert(0, 'Hello');
    doc.getText('body').insert(5, ' Pebble');

    expect(updates).toHaveLength(2);
    await outbox.enqueue('note-1', updates[0]!);
    await outbox.enqueue('note-1', updates[1]!);

    const collapsed = await outbox.peekCollapsed();
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]!.noteId).toBe('note-1');
    expect(collapsed[0]!.count).toBe(2);

    const rehydrated = new Y.Doc();
    Y.applyUpdate(rehydrated, collapsed[0]!.update);
    expect(rehydrated.getText('body').toString()).toBe('Hello Pebble');

    await outbox.ackCounts(new Map([['note-1', 2]]));
    expect(await outbox.peekCollapsed()).toEqual([]);
  });

  it('keeps updates in memory across failed KV writes, preserves order, and flushes on flushPending()', async () => {
    const store = new MemoryDocStore();
    let failOutboxWrite = true;
    const origSet = store.kv.set.bind(store.kv);
    store.kv.set = async (k: string, v: string) => {
      if (k === 'sync:outbox:v1' && failOutboxWrite) {
        throw new Error('QuotaExceededError');
      }
      return origSet(k, v);
    };

    const outbox = new SyncOutbox(store);
    const doc = new Y.Doc();
    const updates: Uint8Array[] = [];
    doc.on('update', (u: Uint8Array) => updates.push(u));
    doc.getText('body').insert(0, 'Hello');
    doc.getText('body').insert(5, ' World');

    await expect(outbox.enqueue('note-1', updates[0]!)).rejects.toThrow('QuotaExceededError');
    expect(await outbox.size()).toBe(1);
    const peekedDuringFailure = await outbox.peekCollapsed();
    expect(peekedDuringFailure).toHaveLength(1);
    expect(peekedDuringFailure[0]!.count).toBe(1);

    failOutboxWrite = false;
    await outbox.enqueue('note-1', updates[1]!);
    expect(await outbox.size()).toBe(2);

    const collapsed = await outbox.peekCollapsed();
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]!.count).toBe(2);

    const rehydrated = new Y.Doc();
    Y.applyUpdate(rehydrated, collapsed[0]!.update);
    expect(rehydrated.getText('body').toString()).toBe('Hello World');

    // Also verify flushPending() persists a failed enqueue when called directly
    failOutboxWrite = true;
    doc.getText('body').insert(11, '!');
    await expect(outbox.enqueue('note-1', updates[2]!)).rejects.toThrow('QuotaExceededError');
    failOutboxWrite = false;
    await outbox.flushPending();
    expect(await outbox.size()).toBe(3);
    const freshOutbox = new SyncOutbox(store);
    expect(await freshOutbox.size()).toBe(3);
  });

  it('ackCounts during a pending failure never removes an update that was not in the acknowledged batch', async () => {
    const store = new MemoryDocStore();
    let failOutboxWrite = false;
    const origSet = store.kv.set.bind(store.kv);
    store.kv.set = async (k: string, v: string) => {
      if (k === 'sync:outbox:v1' && failOutboxWrite) {
        throw new Error('QuotaExceededError');
      }
      return origSet(k, v);
    };

    const outbox = new SyncOutbox(store);
    const doc = new Y.Doc();
    const updates: Uint8Array[] = [];
    doc.on('update', (u: Uint8Array) => updates.push(u));
    doc.getText('body').insert(0, 'First');
    doc.getText('body').insert(5, ' Second');

    await outbox.enqueue('note-1', updates[0]!);
    const peeked = await outbox.peekCollapsed();
    expect(peeked).toHaveLength(1);
    expect(peeked[0]!.count).toBe(1);

    // Second update arrives while storage is full and fails to write
    failOutboxWrite = true;
    await expect(outbox.enqueue('note-1', updates[1]!)).rejects.toThrow('QuotaExceededError');

    // Ack the batch of 1 that was peeked before the failed enqueue
    failOutboxWrite = false;
    await outbox.ackCounts(new Map([['note-1', 1]]));

    expect(await outbox.size()).toBe(1);
    const remaining = await outbox.peekCollapsed();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.count).toBe(1);

    const rehydrated = new Y.Doc();
    Y.applyUpdate(rehydrated, updates[0]!);
    Y.applyUpdate(rehydrated, remaining[0]!.update);
    expect(rehydrated.getText('body').toString()).toBe('First Second');
  });
});

describe('HttpSyncAdapter', () => {
  it('paginates pull when hasMore is true', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            updates: [
              {
                seq: 1,
                clientUpdateId: 'u1',
                noteId: 'n1',
                clientId: 'c1',
                payloadB64: bytesToBase64(new Uint8Array([1])),
                encrypted: false,
                createdAt: '2026-01-01T00:00:00.000Z',
              },
            ],
            registry: [],
            latestSeq: 1,
            hasMore: true,
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            updates: [
              {
                seq: 2,
                clientUpdateId: 'u2',
                noteId: 'n1',
                clientId: 'c1',
                payloadB64: bytesToBase64(new Uint8Array([2])),
                encrypted: false,
                createdAt: '2026-01-01T00:00:01.000Z',
              },
            ],
            registry: [toRegistryEntry(makeNoteMeta('n1'), false)],
            latestSeq: 2,
            hasMore: false,
          }),
          { status: 200 },
        ),
      );

    const adapter = new HttpSyncAdapter({
      baseUrl: 'https://sync.example.com',
      getToken: () => 'tok-123',
      fetchImpl: fetchMock,
    });

    const res = await adapter.pull(0);
    expect(res.updates).toHaveLength(2);
    expect(res.registry).toHaveLength(1);
    expect(res.latestSeq).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('chunks large push payloads by 500-item and 1.5 MiB caps and keeps single oversize updates alone', () => {
    const encoder = new TextEncoder();
    const bigBytes = new Uint8Array(1_200_000).fill(7);
    const bigB64 = bytesToBase64(bigBytes); // ~1.6 MB base64 (> 1.5 MiB)
    const medBytes = new Uint8Array(700_000).fill(3);
    const medB64 = bytesToBase64(medBytes); // ~933 KB base64

    const deltas: SyncDelta[] = [
      {
        clientUpdateId: 'u1',
        noteId: 'n1',
        clientId: 'c1',
        payloadB64: medB64,
        encrypted: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        clientUpdateId: 'u2',
        noteId: 'n2',
        clientId: 'c1',
        payloadB64: medB64,
        encrypted: false,
        createdAt: '2026-01-01T00:00:01.000Z',
      },
      {
        clientUpdateId: 'u3',
        noteId: 'n3',
        clientId: 'c1',
        payloadB64: bigB64,
        encrypted: false,
        createdAt: '2026-01-01T00:00:02.000Z',
      },
      {
        clientUpdateId: 'u4',
        noteId: 'n1',
        clientId: 'c1',
        payloadB64: bytesToBase64(new Uint8Array([1, 2])),
        encrypted: false,
        createdAt: '2026-01-01T00:00:03.000Z',
      },
    ];
    const registry: NoteRegistryEntry[] = [
      toRegistryEntry(makeNoteMeta('n1'), false),
      toRegistryEntry(makeNoteMeta('n3'), false),
      toRegistryEntry(makeNoteMeta('n-orphan'), false),
    ];

    const batches = chunkPushBatches(deltas, registry);
    expect(batches).toHaveLength(4);
    expect(batches[0]!.updates.map((u) => u.clientUpdateId)).toEqual(['u1']);
    expect(batches[0]!.registry.map((r) => r.id)).toEqual(['n1', 'n-orphan']);
    expect(batches[1]!.updates.map((u) => u.clientUpdateId)).toEqual(['u2']);
    expect(batches[1]!.registry).toEqual([]);
    // Single oversize update still goes alone with its registry entry
    expect(batches[2]!.updates.map((u) => u.clientUpdateId)).toEqual(['u3']);
    expect(batches[2]!.registry.map((r) => r.id)).toEqual(['n3']);
    expect(
      encoder.encode(JSON.stringify({ updates: batches[2]!.updates, registry: batches[2]!.registry }))
        .byteLength,
    ).toBeGreaterThan(1_572_864);
    // Subsequent update for n1 does not duplicate n1 registry entry
    expect(batches[3]!.updates.map((u) => u.clientUpdateId)).toEqual(['u4']);
    expect(batches[3]!.registry).toEqual([]);
  });
});

describe('SyncEngine', () => {
  function createMockRemoteAdapter(): SyncAdapter &
    VaultMetaAdapter & {
      vault: VaultInfo;
      serverUpdates: SyncDelta[];
      serverRegistry: NoteRegistryEntry[];
      pushCalls: Array<{ updates: SyncDelta[]; registry: NoteRegistryEntry[] }>;
      nextAckIds: string[] | null;
      pushLatestSeq: number;
    } {
    const initialE2ee: E2eeMeta = {
      enabled: false,
      kdfSalt: null,
      kdfIterations: null,
      keyCheck: null,
    };
    const state = {
      name: 'mock-remote',
      vault: {
        vaultId: 'vault-1',
        e2ee: initialE2ee,
      },
      serverUpdates: [] as SyncDelta[],
      serverRegistry: [] as NoteRegistryEntry[],
      pushCalls: [] as Array<{ updates: SyncDelta[]; registry: NoteRegistryEntry[] }>,
      nextAckIds: null as string[] | null,
      pushLatestSeq: 999,
      async getVault() {
        return state.vault;
      },
      async setVaultE2ee(meta: E2eeMeta) {
        state.vault = { ...state.vault, e2ee: meta };
      },
      async pull(sinceSeq: number) {
        const filtered = state.serverUpdates.filter((u) => (u.seq ?? 0) > sinceSeq);
        const maxSeq = filtered.reduce((acc, u) => Math.max(acc, u.seq ?? 0), sinceSeq);
        return {
          updates: filtered,
          registry: state.serverRegistry,
          latestSeq: maxSeq,
        };
      },
      async push(updates: SyncDelta[], registry: NoteRegistryEntry[]) {
        state.pushCalls.push({ updates, registry });
        const ackIds = state.nextAckIds ?? updates.map((u) => u.clientUpdateId);
        return { ackIds, latestSeq: state.pushLatestSeq };
      },
      async healthCheck() {
        return { ok: true, latencyMs: 1 };
      },
    };
    return state;
  }

  it('advances sync:cursor strictly on pull() and never on push()', async () => {
    const store = new MemoryDocStore();
    const adapter = createMockRemoteAdapter();
    adapter.pushLatestSeq = 500;

    const doc = new Y.Doc();
    doc.getText('body').insert(0, 'hello');
    const update = Y.encodeStateAsUpdate(doc);

    const engine = new SyncEngine({
      store,
      adapter,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async () => update,
      getRegistryEntry: async (id, enc) => toRegistryEntry(makeNoteMeta(id), enc),
      listKnownDocIds: async () => ['n1'],
    });

    await engine.enqueueLocalUpdate('n1', update);
    await engine.push();
    expect(await engine.getCursor()).toBe(0);

    adapter.serverUpdates.push({
      seq: 7,
      clientUpdateId: 'remote-1',
      noteId: 'n1',
      clientId: 'other',
      payloadB64: bytesToBase64(update),
      encrypted: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    await engine.pull();
    expect(await engine.getCursor()).toBe(7);
  });

  it('rejects encrypted=false delta when E2EE is enabled (fail-closed)', async () => {
    const store = new MemoryDocStore();
    const adapter = createMockRemoteAdapter();
    const engine = new SyncEngine({
      store,
      adapter,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async () => null,
      getRegistryEntry: async () => null,
      listKnownDocIds: async () => [],
    });

    await engine.enableE2ee('secret-passphrase');

    adapter.serverUpdates.push({
      seq: 1,
      clientUpdateId: 'bad-unencrypted',
      noteId: 'n1',
      clientId: 'other',
      payloadB64: bytesToBase64(new Uint8Array([1, 2, 3])),
      encrypted: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    await expect(engine.pull()).rejects.toThrow(/unencrypted/i);
  });

  it('refuses to push when E2EE is enabled or status is locked without an unlocked CryptoKey (C4)', async () => {
    const store = new MemoryDocStore();
    const adapter = createMockRemoteAdapter();
    adapter.vault.e2ee = {
      enabled: true,
      kdfSalt: bytesToBase64(generateSalt()),
      kdfIterations: PBKDF2_ITERATIONS,
      keyCheck: null,
    };

    const statuses: SyncStatus[] = [];
    const engine = new SyncEngine({
      store,
      adapter,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async () => new Uint8Array([1, 2, 3]),
      getRegistryEntry: async (id, enc) => toRegistryEntry(makeNoteMeta(id), enc),
      listKnownDocIds: async () => ['n1'],
      onStatusChange: (s) => statuses.push(s),
    });

    await engine.enqueueLocalUpdate('n1', new Uint8Array([1, 2, 3]));
    await engine.syncNow();
    expect(statuses).toContain('locked');
    expect(adapter.pushCalls).toHaveLength(0);

    await expect(engine.push()).rejects.toThrow(/locked/i);
    expect(adapter.pushCalls).toHaveLength(0);
  });

  it('enableE2ee snapshots and encrypts all docs, omits plainIndex, and unlocks via recovery file', async () => {
    const store = new MemoryDocStore();
    const adapter = createMockRemoteAdapter();
    adapter.serverUpdates.push({
      seq: 4,
      clientUpdateId: 'r1',
      noteId: 'n1',
      clientId: 'other',
      payloadB64: bytesToBase64(Y.encodeStateAsUpdate(new Y.Doc())),
      encrypted: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const doc = new Y.Doc();
    doc.getText('body').insert(0, 'Top secret note');
    const snap = Y.encodeStateAsUpdate(doc);

    const engine = new SyncEngine({
      store,
      adapter,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async () => snap,
      getRegistryEntry: async (id, enc) => toRegistryEntry(makeNoteMeta(id, 'Secret'), enc),
      listKnownDocIds: async () => ['n1'],
    });

    const recoveryJson = await engine.enableE2ee('my-vault-passphrase');
    expect(adapter.vault.e2ee.enabled).toBe(true);
    expect(adapter.pushCalls).toHaveLength(1);
    const pushed = adapter.pushCalls[0]!;
    expect(pushed.updates[0]!.encrypted).toBe(true);
    expect(pushed.updates[0]!.isSnapshot).toBe(true);
    expect(pushed.updates[0]!.compactUpToSeq).toBe(4);
    expect(pushed.registry[0]!.plainIndex).toBeUndefined();

    // New engine instance unlocks with recovery file
    const engine2 = new SyncEngine({
      store: new MemoryDocStore(),
      adapter,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async () => null,
      getRegistryEntry: async () => null,
      listKnownDocIds: async () => [],
    });
    await engine2.unlockE2eeWithRecoveryFile(recoveryJson);
    expect(engine2.isUnlocked()).toBe(true);
  });

  it('triggers compaction at >100 updates and resets count only after ackIds', async () => {
    const store = new MemoryDocStore();
    await store.kv.set('sync:note-update-counts', JSON.stringify({ n1: 101 }));
    await store.kv.set('sync:cursor', '12');

    const adapter = createMockRemoteAdapter();
    const doc = new Y.Doc();
    doc.getText('body').insert(0, 'compacted');
    const snap = Y.encodeStateAsUpdate(doc);

    const engine = new SyncEngine({
      store,
      adapter,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async () => snap,
      getRegistryEntry: async (id, enc) => toRegistryEntry(makeNoteMeta(id), enc),
      listKnownDocIds: async () => ['n1'],
    });

    await engine.enqueueLocalUpdate('n1', new Uint8Array([1, 2]));

    // First push with empty ackIds should NOT reset count
    adapter.nextAckIds = [];
    await engine.push();
    const countsAfterNack = JSON.parse(
      (await store.kv.get('sync:note-update-counts')) ?? '{}',
    ) as Record<string, number>;
    expect(countsAfterNack.n1).toBe(101);

    // Second push with valid ackIds resets count to 1
    adapter.nextAckIds = null;
    await engine.push();
    expect(adapter.pushCalls[1]!.updates[0]!.isSnapshot).toBe(true);
    expect(adapter.pushCalls[1]!.updates[0]!.compactUpToSeq).toBe(12);

    const countsAfterAck = JSON.parse(
      (await store.kv.get('sync:note-update-counts')) ?? '{}',
    ) as Record<string, number>;
    expect(countsAfterAck.n1).toBe(1);
  });

  it('chunks 1,200 queued updates into 3 push calls <= 500 and prunes outbox per acked batch', async () => {
    const store = new MemoryDocStore();
    const adapter = createMockRemoteAdapter();
    const sampleUpdate = new Uint8Array([1, 2, 3]);

    const engine = new SyncEngine({
      store,
      adapter,
      debounceMs: 60_000,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async () => sampleUpdate,
      getRegistryEntry: async (id, enc) => toRegistryEntry(makeNoteMeta(id), enc),
      listKnownDocIds: async () => [],
    });

    try {
      for (let i = 0; i < 1200; i += 1) {
        await engine.enqueueLocalUpdate(`note-${i}`, sampleUpdate);
      }

      await engine.push();

      expect(adapter.pushCalls).toHaveLength(3);
      expect(adapter.pushCalls[0]!.updates).toHaveLength(500);
      expect(adapter.pushCalls[1]!.updates).toHaveLength(500);
      expect(adapter.pushCalls[2]!.updates).toHaveLength(200);
      for (const call of adapter.pushCalls) {
        expect(call.updates.length).toBeLessThanOrEqual(500);
        expect(call.registry.length).toBeLessThanOrEqual(500);
      }

      const outbox = new SyncOutbox(store);
      expect(await outbox.size()).toBe(0);
    } finally {
      engine.dispose();
    }
  });

  it('stops on failed batch 2, leaving batches 2-3 queued and batch 1 pruned', async () => {
    const store = new MemoryDocStore();
    const baseAdapter = createMockRemoteAdapter();
    let callIndex = 0;
    const failingAdapter: SyncAdapter = {
      name: baseAdapter.name,
      pull: baseAdapter.pull.bind(baseAdapter),
      healthCheck: baseAdapter.healthCheck.bind(baseAdapter),
      push: async (updates, registry) => {
        callIndex += 1;
        if (callIndex === 2) {
          throw new Error('Batch 2 failed');
        }
        return baseAdapter.push(updates, registry);
      },
    };

    const sampleUpdate = new Uint8Array([4, 5, 6]);
    const engine = new SyncEngine({
      store,
      adapter: failingAdapter,
      debounceMs: 60_000,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async () => sampleUpdate,
      getRegistryEntry: async (id, enc) => toRegistryEntry(makeNoteMeta(id), enc),
      listKnownDocIds: async () => [],
    });

    try {
      for (let i = 0; i < 1200; i += 1) {
        await engine.enqueueLocalUpdate(`note-${i}`, sampleUpdate);
      }

      await expect(engine.push()).rejects.toThrow('Batch 2 failed');

      expect(callIndex).toBe(2);
      expect(baseAdapter.pushCalls).toHaveLength(1);
      expect(baseAdapter.pushCalls[0]!.updates).toHaveLength(500);

      const outbox = new SyncOutbox(store);
      expect(await outbox.size()).toBe(700);
      const remaining = await outbox.peekCollapsed();
      expect(remaining.some((item) => item.noteId === 'note-0')).toBe(false);
      expect(remaining.some((item) => item.noteId === 'note-499')).toBe(false);
      expect(remaining.some((item) => item.noteId === 'note-500')).toBe(true);
      expect(remaining.some((item) => item.noteId === 'note-1199')).toBe(true);
    } finally {
      engine.dispose();
    }
  });

  it('LocalSyncAdapter is a no-op', async () => {
    const local = new LocalSyncAdapter();
    expect(await local.pull(0)).toEqual({ updates: [], registry: [], latestSeq: 0 });
    expect(await local.push([], [])).toEqual({ ackIds: [], latestSeq: 0 });
    expect((await local.healthCheck()).ok).toBe(true);
  });

  it('enqueueLocalUpdate writes nothing to KV while adapter is local', async () => {
    const store = new MemoryDocStore();
    const kvSetSpy = vi.spyOn(store.kv, 'set');
    const engine = new SyncEngine({
      store,
      adapter: new LocalSyncAdapter(),
      debounceMs: 60_000,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async () => null,
      getRegistryEntry: async () => null,
      listKnownDocIds: async () => [],
    });

    try {
      await engine.enqueueLocalUpdate('n1', new Uint8Array([1, 2, 3]));
      await engine.enqueueLocalUpdate('n1', new Uint8Array([4, 5, 6]));

      expect(kvSetSpy).not.toHaveBeenCalled();
      expect(await store.kv.get('sync:outbox:v1')).toBeNull();
      expect(await new SyncOutbox(store).size()).toBe(0);
    } finally {
      engine.dispose();
    }
  });

  it('failing first pull keeps sync:needsFullEnqueue so a new engine on the same store pushes everything', async () => {
    const store = new MemoryDocStore();
    await store.kv.set('sync:needsFullEnqueue', '1');

    const doc1 = new Y.Doc();
    doc1.getText('body').insert(0, 'Note one');
    const snap1 = Y.encodeStateAsUpdate(doc1);

    const doc2 = new Y.Doc();
    doc2.getText('body').insert(0, 'Note two');
    const snap2 = Y.encodeStateAsUpdate(doc2);

    const snapshots = new Map<string, Uint8Array>([
      ['n1', snap1],
      ['n2', snap2],
    ]);

    const failingRemote = createMockRemoteAdapter();
    failingRemote.pull = async () => {
      throw new Error('Network down');
    };

    const engine1 = new SyncEngine({
      store,
      adapter: failingRemote,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async (id) => snapshots.get(id) ?? null,
      getRegistryEntry: async (id, enc) => toRegistryEntry(makeNoteMeta(id), enc),
      listKnownDocIds: async () => ['n1', 'n2'],
    });

    await expect(engine1.syncNow()).rejects.toThrow('Network down');
    expect(failingRemote.pushCalls).toHaveLength(0);
    expect(await store.kv.get('sync:needsFullEnqueue')).toBe('1');
    engine1.dispose();

    const workingRemote = createMockRemoteAdapter();
    const engine2 = new SyncEngine({
      store,
      adapter: workingRemote,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async (id) => snapshots.get(id) ?? null,
      getRegistryEntry: async (id, enc) => toRegistryEntry(makeNoteMeta(id), enc),
      listKnownDocIds: async () => ['n1', 'n2'],
    });

    await engine2.syncNow();
    expect(workingRemote.pushCalls).toHaveLength(1);
    const pushedIds = workingRemote.pushCalls[0]!.updates.map((u) => u.noteId).sort();
    expect(pushedIds).toEqual(['n1', 'n2']);
    expect(await store.kv.get('sync:needsFullEnqueue')).toBe('');
    engine2.dispose();
  });

  it('failed KV write on enqueueLocalUpdate then success pushes both updates in order', async () => {
    const store = new MemoryDocStore();
    let failFirstOutboxWrite = true;
    const origSet = store.kv.set.bind(store.kv);
    store.kv.set = async (k: string, v: string) => {
      if (k === 'sync:outbox:v1' && failFirstOutboxWrite) {
        failFirstOutboxWrite = false;
        throw new Error('QuotaExceededError');
      }
      return origSet(k, v);
    };

    const adapter = createMockRemoteAdapter();
    const engine = new SyncEngine({
      store,
      adapter,
      debounceMs: 60_000,
      applyRemoteUpdate: () => {},
      loadDocSnapshot: async () => null,
      getRegistryEntry: async (id, enc) => toRegistryEntry(makeNoteMeta(id), enc),
      listKnownDocIds: async () => ['n1'],
    });

    try {
      const doc = new Y.Doc();
      const updates: Uint8Array[] = [];
      doc.on('update', (u: Uint8Array) => updates.push(u));
      doc.getText('body').insert(0, 'Hello');
      doc.getText('body').insert(5, ' World');

      await expect(engine.enqueueLocalUpdate('n1', updates[0]!)).rejects.toThrow(
        'QuotaExceededError',
      );
      await engine.enqueueLocalUpdate('n1', updates[1]!);

      await engine.push();
      expect(adapter.pushCalls).toHaveLength(1);
      expect(adapter.pushCalls[0]!.updates).toHaveLength(1);

      const pushed = adapter.pushCalls[0]!.updates[0]!;
      expect(pushed.noteId).toBe('n1');
      const remoteDoc = new Y.Doc();
      const bytes = Uint8Array.from(atob(pushed.payloadB64), (c) => c.charCodeAt(0));
      Y.applyUpdate(remoteDoc, bytes);
      expect(remoteDoc.getText('body').toString()).toBe('Hello World');
    } finally {
      engine.dispose();
    }
  });
});

describe('SupabaseAdapter', () => {
  it('configures createClient with SecureStore-backed storage and zero localStorage writes (C3)', async () => {
    createClientSpy.mockReset();
    const storage = makeMemoryStorage();
    const fakeClient = {
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
      },
    } as unknown as SupabaseClient;
    createClientSpy.mockReturnValue(fakeClient);

    const setItemSpy = vi.fn();
    const origLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: vi.fn(() => null),
        setItem: setItemSpy,
        removeItem: vi.fn(),
        clear: vi.fn(),
        key: vi.fn(() => null),
        length: 0,
      },
    });

    try {
      const adapter = new SupabaseAdapter({
        url: 'https://proj.supabase.co',
        anonKey: 'anon-key',
        storage,
      });

      expect(createClientSpy).toHaveBeenCalledWith('https://proj.supabase.co', 'anon-key', {
        auth: {
          storage,
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
        global: {
          fetch: expect.any(Function),
        },
      });
      await expect(adapter.pull(0)).rejects.toThrow(/not signed in/i);
      expect(setItemSpy).not.toHaveBeenCalled();
    } finally {
      if (origLocalStorage === undefined) {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      } else {
        Object.defineProperty(globalThis, 'localStorage', {
          configurable: true,
          value: origLocalStorage,
        });
      }
    }
  });

  it('handles duplicate ackIds, null plainIndex, and bounded C2 compaction prune preserving seq > compactUpToSeq', async () => {
    interface StoredRow {
      seq: number;
      client_update_id: string;
      note_id: string;
      user_id: string;
      encrypted: boolean;
    }

    const noteUpserts: Array<Record<string, unknown>> = [];
    const storedRows: StoredRow[] = [
      { seq: 5, client_update_id: 'old-1', note_id: 'n1', user_id: 'user-1', encrypted: false },
      { seq: 10, client_update_id: 'old-2', note_id: 'n1', user_id: 'user-1', encrypted: false },
      { seq: 11, client_update_id: 'concurrent-1', note_id: 'n1', user_id: 'user-1', encrypted: false },
    ];
    let nextSeq = 12;

    const mockClient = {
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: 'user-1', user_metadata: {} } },
          error: null,
        }),
      },
      from: (table: string) => {
        if (table === 'notes') {
          return {
            upsert: async (rows: Array<Record<string, unknown>>) => {
              noteUpserts.push(...rows);
              return { error: null };
            },
          };
        }
        if (table === 'note_updates') {
          return {
            upsert: (
              rows: Array<{
                client_update_id: string;
                note_id: string;
                user_id: string;
                encrypted: boolean;
              }>,
            ) => ({
              select: async () => {
                // Simulate ignoreDuplicates: if already present, return empty array
                const inserted: Array<{ seq: number; client_update_id: string; note_id: string }> =
                  [];
                for (const r of rows) {
                  const exists = storedRows.some(
                    (s) => s.client_update_id === r.client_update_id,
                  );
                  if (!exists) {
                    const row: StoredRow = {
                      seq: nextSeq++,
                      client_update_id: r.client_update_id,
                      note_id: r.note_id,
                      user_id: r.user_id,
                      encrypted: r.encrypted,
                    };
                    storedRows.push(row);
                    inserted.push({
                      seq: row.seq,
                      client_update_id: row.client_update_id,
                      note_id: row.note_id,
                    });
                  }
                }
                return { data: inserted, error: null };
              },
            }),
            select: () => {
              const filters: Record<string, unknown> = {};
              const builder = {
                eq: (col: string, val: unknown) => {
                  filters[col] = val;
                  return builder;
                },
                maybeSingle: async () => {
                  const match = storedRows.find(
                    (r) =>
                      r.user_id === filters.user_id &&
                      r.client_update_id === filters.client_update_id,
                  );
                  return { data: match ? { seq: match.seq } : null, error: null };
                },
              };
              return builder;
            },
            delete: () => {
              const eqFilters: Record<string, unknown> = {};
              let lteSeq: number | null = null;
              let ltSeq: number | null = null;
              const builder = {
                eq: (col: string, val: unknown) => {
                  eqFilters[col] = val;
                  return builder;
                },
                lte: (col: string, val: number) => {
                  if (col === 'seq') lteSeq = val;
                  return builder;
                },
                lt: (col: string, val: number) => {
                  if (col === 'seq') ltSeq = val;
                  return builder;
                },
                then: (resolve: (val: { error: null }) => void) => {
                  for (let i = storedRows.length - 1; i >= 0; i--) {
                    const row = storedRows[i]!;
                    const matchEq =
                      (eqFilters.user_id === undefined || row.user_id === eqFilters.user_id) &&
                      (eqFilters.note_id === undefined || row.note_id === eqFilters.note_id) &&
                      (eqFilters.encrypted === undefined || row.encrypted === eqFilters.encrypted);
                    const matchLte = lteSeq === null || row.seq <= lteSeq;
                    const matchLt = ltSeq === null || row.seq < ltSeq;
                    if (matchEq && matchLte && matchLt) {
                      storedRows.splice(i, 1);
                    }
                  }
                  resolve({ error: null });
                },
              };
              return builder;
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as unknown as SupabaseClient;

    const adapter = new SupabaseAdapter({
      url: 'https://proj.supabase.co',
      anonKey: 'anon-key',
      storage: makeMemoryStorage(),
      client: mockClient,
    });

    // 1) Push duplicate clientUpdateId -> still returns in ackIds, and omitted plainIndex sets null/[]
    const dupRes = await adapter.push(
      [
        {
          clientUpdateId: 'old-1',
          noteId: 'n1',
          clientId: 'c1',
          payloadB64: bytesToBase64(new Uint8Array([1, 2])),
          encrypted: true,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      [toRegistryEntry(makeNoteMeta('n1'), true)],
    );
    expect(dupRes.ackIds).toEqual(['old-1']);
    expect(noteUpserts[0]).toMatchObject({
      id: 'n1',
      title: null,
      tags: [],
      pinned: null,
      archived: null,
    });

    // 2) Push snapshot with compactUpToSeq=10 -> seq 5,10 deleted; seq 11 (> compactUpToSeq) and seq 12 (newSeq) survive!
    await adapter.push(
      [
        {
          clientUpdateId: 'snap-1',
          noteId: 'n1',
          clientId: 'c1',
          payloadB64: bytesToBase64(new Uint8Array([9, 9])),
          encrypted: false,
          isSnapshot: true,
          compactUpToSeq: 10,
          createdAt: '2026-01-01T00:00:05.000Z',
        },
      ],
      [],
    );

    expect(storedRows.map((r) => r.seq)).toEqual([11, 12]);
  });
});
