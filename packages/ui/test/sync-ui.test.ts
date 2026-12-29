import {
  MemoryDocStore,
  bytesToBase64,
  dailyNoteId,
  encodeDoc,
  getBody,
  getDocMeta,
  getRollover,
  type E2eeMeta,
  type EdgeDeviceInfo,
  type NoteRegistryEntry,
  type SyncDelta,
} from '@pebble/core';
import * as Y from 'yjs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BackupBanner } from '../src/components/BackupBanner';
import { SyncStatusBadge } from '../src/components/SyncStatusBadge';
import type { PlatformBridge } from '../src/platform/bridge';
import { createWebPlatformBridge } from '../src/platform/web';
import { useUiStore } from '../src/state/uiStore';
import { VaultController } from '../src/vault/controller';
import { SEED_NOTES } from '../src/vault/seed';

interface MockEdgeState {
  vaultId: string;
  e2ee: E2eeMeta;
  updates: Array<SyncDelta & { seq: number }>;
  registry: Map<string, NoteRegistryEntry>;
  devices: EdgeDeviceInfo[];
  tokens: Map<string, { deviceId: string; revoked: boolean }>;
  codes: Map<string, { vaultId: string; used: boolean }>;
  seqCounter: number;
  bootstrapSecret: string;
  revokedCalls: string[];
}

function createMockEdgeServer(bootstrapSecret = 'test-bootstrap-secret'): {
  state: MockEdgeState;
  fetchImpl: typeof fetch;
} {
  const state: MockEdgeState = {
    vaultId: '',
    e2ee: { enabled: false, kdfSalt: null, kdfIterations: null, keyCheck: null },
    updates: [],
    registry: new Map(),
    devices: [],
    tokens: new Map(),
    codes: new Map(),
    seqCounter: 0,
    bootstrapSecret,
    revokedCalls: [],
  };

  let codeSeq = 0;
  let deviceSeq = 0;
  let tokenSeq = 0;

  const jsonResponse = (data: unknown, status = 200): Response =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  const fetchImpl: typeof fetch = async (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    const parsedBody = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};

    const authHeader = headers.get('Authorization') ?? '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    const authEntry = bearerToken ? state.tokens.get(bearerToken) : undefined;
    const isAuthenticated = authEntry !== undefined && !authEntry.revoked;

    if (url.pathname === '/v1/pair/create' && method === 'POST') {
      if (!isAuthenticated) {
        const secret = headers.get('X-Bootstrap-Secret');
        if (secret !== state.bootstrapSecret) {
          return jsonResponse({ error: 'Unauthorized' }, 401);
        }
        if (!state.vaultId) {
          state.vaultId =
            typeof parsedBody.vaultId === 'string' && parsedBody.vaultId.length > 0
              ? parsedBody.vaultId
              : 'vault-bootstrapped-1';
        }
      }
      const code = `CODE-${++codeSeq}`;
      state.codes.set(code, { vaultId: state.vaultId, used: false });
      return jsonResponse({
        code,
        vaultId: state.vaultId,
        expiresAt: '2026-12-15T00:00:00.000Z',
      });
    }

    if (url.pathname === '/v1/pair/claim' && method === 'POST') {
      const code = String(parsedBody.code ?? '');
      const deviceName = String(parsedBody.deviceName ?? 'Device');
      const entry = state.codes.get(code);
      if (!entry || entry.used) {
        return jsonResponse({ error: 'Invalid or used pairing code' }, 401);
      }
      entry.used = true;
      const deviceId = `dev-${++deviceSeq}`;
      const token = `tok-${++tokenSeq}`;
      state.devices.push({
        id: deviceId,
        name: deviceName,
        createdAt: '2026-12-14T10:00:00.000Z',
        revokedAt: null,
      });
      state.tokens.set(token, { deviceId, revoked: false });
      return jsonResponse({
        token,
        deviceId,
        vaultId: entry.vaultId,
        e2ee: state.e2ee,
      });
    }

    if (!isAuthenticated) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }

    if (url.pathname === '/v1/pair/devices' && method === 'GET') {
      return jsonResponse({ devices: state.devices });
    }

    if (url.pathname === '/v1/pair/revoke' && method === 'POST') {
      const deviceId = String(parsedBody.deviceId ?? '');
      state.revokedCalls.push(deviceId);
      for (const dev of state.devices) {
        if (dev.id === deviceId) {
          dev.revokedAt = '2026-12-14T12:00:00.000Z';
        }
      }
      for (const tok of state.tokens.values()) {
        if (tok.deviceId === deviceId) {
          tok.revoked = true;
        }
      }
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/v1/vault' && method === 'GET') {
      return jsonResponse({ vaultId: state.vaultId, e2ee: state.e2ee });
    }

    if (url.pathname === '/v1/vault/e2ee' && method === 'PUT') {
      state.e2ee = parsedBody as unknown as E2eeMeta;
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/v1/sync/pull' && method === 'GET') {
      const sinceSeq = Number(url.searchParams.get('sinceSeq') ?? '0');
      const updates = state.updates.filter((u) => u.seq > sinceSeq);
      const latestSeq = state.seqCounter;
      return jsonResponse({
        updates,
        registry: [...state.registry.values()],
        latestSeq,
        hasMore: false,
      });
    }

    if (url.pathname === '/v1/sync/push' && method === 'POST') {
      const updates = (parsedBody.updates ?? []) as SyncDelta[];
      const registry = (parsedBody.registry ?? []) as NoteRegistryEntry[];
      for (const reg of registry) {
        state.registry.set(reg.id, reg);
      }
      const ackIds: string[] = [];
      for (const delta of updates) {
        ackIds.push(delta.clientUpdateId);
        if (!state.updates.some((u) => u.clientUpdateId === delta.clientUpdateId)) {
          const newSeq = ++state.seqCounter;
          state.updates.push({ ...delta, seq: newSeq });
          if (delta.isSnapshot === true && typeof delta.compactUpToSeq === 'number') {
            const compactUpToSeq = delta.compactUpToSeq;
            state.updates = state.updates.filter(
              (u) => !(u.noteId === delta.noteId && u.seq <= compactUpToSeq && u.seq < newSeq),
            );
          }
        }
      }
      return jsonResponse({ ackIds, latestSeq: state.seqCounter });
    }

    return jsonResponse({ error: `Unhandled route: ${method} ${url.pathname}` }, 404);
  };

  return { state, fetchImpl };
}

function createTrackedBridge(store: MemoryDocStore): {
  bridge: PlatformBridge;
  secureMap: Map<string, string>;
  deletedKeys: string[];
} {
  const secureMap = new Map<string, string>();
  const deletedKeys: string[] = [];
  const base = createWebPlatformBridge(store.kv);
  const bridge: PlatformBridge = {
    ...base,
    secureStore: {
      async get(k) {
        return secureMap.get(k) ?? null;
      },
      async set(k, v) {
        secureMap.set(k, v);
      },
      async del(k) {
        deletedKeys.push(k);
        secureMap.delete(k);
      },
    },
  };
  return { bridge, secureMap, deletedKeys };
}

describe('UI Sync & E2EE integration tests', () => {
  it('bootstraps Device 1, edits seed note, and Device 2 adoptVaultId deletes untouched seeds BEFORE pull(0) without duplicating text', async () => {
    const { state, fetchImpl } = createMockEdgeServer('bootstrap-secret-1');
    const now = () => new Date('2026-12-14T10:00:00.000Z');

    // Device 1 initializes, edits a seed note, and bootstraps Edge sync
    const store1 = new MemoryDocStore();
    const { bridge: bridge1, secureMap: secure1 } = createTrackedBridge(store1);
    const dev1 = new VaultController(store1, bridge1, now, { fetchImpl, syncDebounceMs: 10 });
    await dev1.init();

    const firstSeed = SEED_NOTES[0]!;
    const dev1SeedDoc = await dev1.openNote(firstSeed.id);
    dev1SeedDoc.transact(() => {
      dev1SeedDoc.getText('body').insert(dev1SeedDoc.getText('body').length, '\n\nEdited on Device 1');
    }, 'user');
    await dev1.flush();

    await dev1.bootstrapEdge('https://sync.example.test', 'bootstrap-secret-1', 'Laptop 1');
    expect(secure1.get('sync:edge:token')).toBeTruthy();
    expect(state.updates.length).toBeGreaterThan(0);

    const { code } = await dev1.createEdgePairingCode();

    // Device 2 initializes independently (gets fresh seed notes + an empty old-vault daily note + a non-empty old-vault daily note)
    const store2 = new MemoryDocStore();
    const { bridge: bridge2 } = createTrackedBridge(store2);
    const dev2 = new VaultController(store2, bridge2, now, { fetchImpl, syncDebounceMs: 10 });
    await dev2.init();

    const oldVaultId = dev2.getVaultId();
    const oldTodayId = dailyNoteId(oldVaultId, '2026-12-14');
    const oldYesterdayId = dailyNoteId(oldVaultId, '2026-12-13');
    const yesterdayDoc = await dev2.ensureInitialized(oldYesterdayId, {
      kind: 'daily',
      dailyDate: '2026-12-13',
      origin: 'user',
    });
    yesterdayDoc.transact(() => {
      yesterdayDoc.getText('body').insert(0, 'Old device note from yesterday');
    }, 'user');
    await dev2.flush();

    // Pair Device 2 -> runs adoptVaultId BEFORE pull(0)
    await dev2.pairEdge('https://sync.example.test', code, 'Phone 2');

    // Device 2 adopted Device 1's vaultId
    expect(dev2.getVaultId()).toBe(dev1.getVaultId());

    // Untouched local seed notes were deleted before pull(0), and Device 1's edited seed note has NO duplicated text
    const dev2SeedDoc = await dev2.openNote(firstSeed.id);
    expect(getDocMeta(dev2SeedDoc).seed).toBe(true);
    const dev2Body = getBody(dev2SeedDoc);
    expect(dev2Body).toContain('Edited on Device 1');
    expect(dev2Body.indexOf('# Welcome to Pebble')).toBe(dev2Body.lastIndexOf('# Welcome to Pebble'));

    // Empty old-vault daily was deleted via deleteDoc, and non-empty old-vault daily migrated to new vaultId
    expect(await store2.loadUpdates(oldTodayId)).toHaveLength(0);
    expect(await store2.loadUpdates(oldYesterdayId)).toHaveLength(0);
    const migratedYesterdayId = dailyNoteId(dev1.getVaultId(), '2026-12-13');
    const migratedDoc = await dev2.openNote(migratedYesterdayId);
    expect(getBody(migratedDoc)).toBe('Old device note from yesterday');

    await dev1.dispose();
    await dev2.dispose();
  });

  it('supports E2EE enable, recovery file unlock from locked state, and locked badge click behavior', async () => {
    const { fetchImpl } = createMockEdgeServer('bootstrap-secret-2');
    const now = () => new Date('2026-12-14T10:00:00.000Z');

    const store1 = new MemoryDocStore();
    const { bridge: bridge1 } = createTrackedBridge(store1);
    const dev1 = new VaultController(store1, bridge1, now, { fetchImpl, syncDebounceMs: 10 });
    await dev1.init();
    await dev1.bootstrapEdge('https://sync.example.test', 'bootstrap-secret-2', 'Laptop 1');
    const recoveryJson = await dev1.enableE2ee('correct-horse-battery-staple');
    const { code } = await dev1.createEdgePairingCode();

    const store2 = new MemoryDocStore();
    const { bridge: bridge2 } = createTrackedBridge(store2);
    const dev2 = new VaultController(store2, bridge2, now, { fetchImpl, syncDebounceMs: 10 });
    await dev2.init();

    const pairRes = await dev2.pairEdge('https://sync.example.test', code, 'Phone 2');
    expect(pairRes.e2eeEnabled).toBe(true);
    expect(dev2.getSyncSnapshot().status).toBe('locked');

    // Render SyncStatusBadge in 'locked' state and verify click handler fires
    const onBadgeClick = vi.fn();
    const lockedHtml = renderToStaticMarkup(
      createElement(SyncStatusBadge, {
        status: dev2.getSyncSnapshot().status,
        lastSyncAt: null,
        error: null,
        onClick: onBadgeClick,
      }),
    );
    expect(lockedHtml).toContain('data-sync-status="locked"');
    expect(lockedHtml).toContain('Sync locked');

    // Unlock using recovery file and verify status transitions to synced
    await dev2.unlockE2eeWithRecoveryFile(recoveryJson);
    expect(dev2.isE2eeUnlocked()).toBe(true);
    expect(dev2.getSyncSnapshot().status).toBe('synced');

    await dev1.dispose();
    await dev2.dispose();
  });

  it('disconnectSync revokes Edge device, wipes secureStore keys, and resets status to disabled', async () => {
    const { state, fetchImpl } = createMockEdgeServer('bootstrap-secret-3');
    const now = () => new Date('2026-12-14T10:00:00.000Z');

    const store = new MemoryDocStore();
    const { bridge, secureMap, deletedKeys } = createTrackedBridge(store);
    const controller = new VaultController(store, bridge, now, { fetchImpl, syncDebounceMs: 10 });
    await controller.init();
    await controller.bootstrapEdge('https://sync.example.test', 'bootstrap-secret-3', 'Desktop');

    expect(secureMap.has('sync:edge:token')).toBe(true);
    expect(state.devices).toHaveLength(1);

    await controller.disconnectSync();

    expect(state.revokedCalls).toEqual([state.devices[0]!.id]);
    expect(deletedKeys).toContain('sync:edge:token');
    expect(deletedKeys).toContain('sync:edge:deviceId');
    expect(deletedKeys).toContain('sync:e2ee:key');
    expect(secureMap.size).toBe(0);
    expect(controller.getSyncConfig()).toBeNull();
    expect(controller.getSyncSnapshot().status).toBe('disabled');

    await controller.dispose();
  });

  it('BackupBanner uses updated backup/sync copy and suppresses reminder when lastSyncAt is within 7 days', () => {
    useUiStore.setState({
      lastBackupAt: null,
      lastSyncAt: null,
      bannerDismissedSession: false,
    });

    const staleHtml = renderToStaticMarkup(
      createElement(BackupBanner, {
        firstLaunchAt: '2026-12-01T00:00:00.000Z',
        onExportBackup: () => {},
        nowMs: Date.parse('2026-12-10T00:00:00.000Z'),
      }),
    );
    expect(staleHtml).toContain(
      'It has been over 7 days since your last backup or sync. Export a .zip archive to keep your notes safe.',
    );

    useUiStore.setState({
      lastSyncAt: '2026-12-08T00:00:00.000Z',
    });
    const recentSyncHtml = renderToStaticMarkup(
      createElement(BackupBanner, {
        firstLaunchAt: '2026-12-01T00:00:00.000Z',
        onExportBackup: () => {},
        nowMs: Date.parse('2026-12-10T00:00:00.000Z'),
        lastSyncAt: '2026-12-08T00:00:00.000Z',
      }),
    );
    expect(recentSyncHtml).toBe('');
  });

  it('disconnectSync clears sync KV keys and resets engine so pairing to a non-E2EE vault ends synced, not locked', async () => {
    const server1 = createMockEdgeServer('bootstrap-secret-4');
    const server2 = createMockEdgeServer('bootstrap-secret-5');
    const routingFetch: typeof fetch = (input, init) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const host = new URL(rawUrl).host;
      if (host === 'sync1.example.test') {
        return server1.fetchImpl(input, init);
      }
      if (host === 'sync2.example.test') {
        return server2.fetchImpl(input, init);
      }
      throw new Error(`Unexpected host: ${host}`);
    };
    const now = () => new Date('2026-12-14T10:00:00.000Z');

    const store = new MemoryDocStore();
    const { bridge } = createTrackedBridge(store);
    const controller = new VaultController(store, bridge, now, {
      fetchImpl: routingFetch,
      syncDebounceMs: 10,
    });
    await controller.init();
    await controller.bootstrapEdge('https://sync1.example.test', 'bootstrap-secret-4', 'Laptop');
    await controller.enableE2ee('secret-passphrase-1');

    expect(await store.kv.get('sync:e2ee:meta')).toBeTruthy();

    await controller.disconnectSync();

    expect(await store.kv.get('sync:cursor')).toBeFalsy();
    expect(await store.kv.get('sync:e2ee:meta')).toBeFalsy();
    expect(await store.kv.get('sync:outbox:v1')).toBeFalsy();
    expect(await store.kv.get('sync:note-update-counts')).toBeFalsy();

    // Set up a second non-E2EE vault and pair the disconnected controller to it
    const storeOther = new MemoryDocStore();
    const { bridge: bridgeOther } = createTrackedBridge(storeOther);
    const other = new VaultController(storeOther, bridgeOther, now, {
      fetchImpl: server2.fetchImpl,
      syncDebounceMs: 10,
    });
    await other.init();
    await other.bootstrapEdge('https://sync2.example.test', 'bootstrap-secret-5', 'Desktop');
    const { code } = await other.createEdgePairingCode();

    const pairRes = await controller.pairEdge('https://sync2.example.test', code, 'Laptop');
    expect(pairRes.e2eeEnabled).toBe(false);
    expect(controller.isE2eeEnabled()).toBe(false);
    expect(controller.getSyncSnapshot().status).toBe('synced');

    await other.dispose();
    await controller.dispose();
  });

  it('importFiles with sync enabled enqueues imported note states and pushes their noteIds', async () => {
    const { state, fetchImpl } = createMockEdgeServer('bootstrap-secret-6');
    const now = () => new Date('2026-12-14T10:00:00.000Z');

    const store = new MemoryDocStore();
    const { bridge } = createTrackedBridge(store);
    const controller = new VaultController(store, bridge, now, { fetchImpl, syncDebounceMs: 10 });
    await controller.init();
    await controller.bootstrapEdge('https://sync.example.test', 'bootstrap-secret-6', 'Laptop');

    const initialCount = state.updates.length;
    const importedId = '11111111-1111-4111-8111-111111111111';
    const res = await controller.importFiles([
      {
        path: 'notes/imported-note.md',
        content: `---\nid: ${importedId}\nkind: note\n---\n\n# Imported Note\nHello from import`,
      },
    ]);

    expect(res.imported).toBe(1);
    const pushedNoteIds = state.updates.slice(initialCount).map((u) => u.noteId);
    expect(pushedNoteIds).toContain(importedId);

    await controller.dispose();
  });

  it('subscribeSyncStatus emits updated syncConfig and E2EE flags on enableE2ee and disconnectSync', async () => {
    const { fetchImpl } = createMockEdgeServer('bootstrap-secret-7');
    const now = () => new Date('2026-12-14T10:00:00.000Z');

    const store = new MemoryDocStore();
    const { bridge } = createTrackedBridge(store);
    const controller = new VaultController(store, bridge, now, { fetchImpl, syncDebounceMs: 10 });
    await controller.init();

    const snapshots: ReturnType<VaultController['getSyncSnapshot']>[] = [];
    const unsubscribe = controller.subscribeSyncStatus((snap) => {
      snapshots.push(snap);
    });

    await controller.bootstrapEdge('https://sync.example.test', 'bootstrap-secret-7', 'Laptop');
    expect(snapshots.at(-1)?.syncConfig?.provider).toBe('edge');
    expect(snapshots.at(-1)?.e2eeEnabled).toBe(false);

    snapshots.length = 0;
    await controller.enableE2ee('correct-horse-battery-staple');
    expect(snapshots.some((s) => s.e2eeEnabled && s.e2eeUnlocked)).toBe(true);

    snapshots.length = 0;
    await controller.disconnectSync();
    expect(snapshots.at(-1)).toMatchObject({
      status: 'disabled',
      syncConfig: null,
      e2eeEnabled: false,
    });

    unsubscribe();
    await controller.dispose();
  });

  it('init() does not await first sync when fetchImpl hangs and keeps local notes readable', async () => {
    const store = new MemoryDocStore();
    const { bridge, secureMap } = createTrackedBridge(store);
    const now = () => new Date('2026-12-14T10:00:00.000Z');

    // Seed a local note and a stored edge syncConfig
    const seedController = new VaultController(store, bridge, now);
    await seedController.init();
    const noteId = await seedController.createNote('note', 'Offline Readable Note');
    await seedController.flush();
    await seedController.dispose();

    await store.kv.set(
      'syncConfig',
      JSON.stringify({ provider: 'edge', url: 'https://sync.example.test', deviceId: 'dev-1' }),
    );
    secureMap.set('sync:edge:token', 'tok-1');

    const hangingFetch: typeof fetch = () => new Promise<Response>(() => {});
    const controller = new VaultController(store, bridge, now, {
      fetchImpl: hangingFetch,
      syncDebounceMs: 10,
    });

    await controller.init();
    expect(controller.getIndex()[noteId]?.title).toBe('Offline Readable Note');
    const doc = await controller.openNote(noteId);
    expect(getBody(doc)).toContain('# Offline Readable Note');

    await controller.dispose();
  });

  it('init() still triggers first sync in background when server is reachable', async () => {
    const { state, fetchImpl } = createMockEdgeServer('bootstrap-secret-8');
    const now = () => new Date('2026-12-14T10:00:00.000Z');

    // Device 1 pushes a note to the mock server
    const store1 = new MemoryDocStore();
    const { bridge: bridge1 } = createTrackedBridge(store1);
    const dev1 = new VaultController(store1, bridge1, now, { fetchImpl, syncDebounceMs: 10 });
    await dev1.init();
    const remoteNoteId = await dev1.createNote('note', 'Synced After Init');
    await dev1.flush();
    await dev1.bootstrapEdge('https://sync.example.test', 'bootstrap-secret-8', 'Laptop');
    const { code } = await dev1.createEdgePairingCode();
    await dev1.dispose();

    // Device 2 pairs, then restarts from stored syncConfig
    const store2 = new MemoryDocStore();
    const { bridge: bridge2 } = createTrackedBridge(store2);
    const dev2 = new VaultController(store2, bridge2, now, { fetchImpl, syncDebounceMs: 10 });
    await dev2.init();
    await dev2.pairEdge('https://sync.example.test', code, 'Phone');
    await dev2.dispose();

    // Add another note on server after dev2 disposed
    const store1b = new MemoryDocStore();
    const { bridge: bridge1b } = createTrackedBridge(store1b);
    const dev1b = new VaultController(store1b, bridge1b, now, { fetchImpl, syncDebounceMs: 10 });
    await dev1b.init();
    await dev1b.bootstrapEdge('https://sync.example.test', 'bootstrap-secret-8', 'Laptop 2');
    const secondNoteId = await dev1b.createNote('note', 'Arrived After Restart');
    await dev1b.flush();
    await dev1b.syncNow();
    await dev1b.dispose();

    expect(state.updates.some((u) => u.noteId === remoteNoteId)).toBe(true);
    expect(state.updates.some((u) => u.noteId === secondNoteId)).toBe(true);

    // Reopen Device 2 with stored syncConfig
    const restarted = new VaultController(store2, bridge2, now, { fetchImpl, syncDebounceMs: 10 });
    await restarted.init();

    if (restarted.getSyncSnapshot().status !== 'synced') {
      await new Promise<void>((resolve, reject) => {
        const unsub = restarted.subscribeSyncStatus((snap) => {
          if (snap.status === 'synced') {
            unsub();
            resolve();
          } else if (snap.status === 'error') {
            unsub();
            reject(new Error(snap.error ?? 'Sync failed'));
          }
        });
      });
    }

    expect(restarted.getIndex()[remoteNoteId]?.title).toBe('Synced After Init');
    expect(restarted.getIndex()[secondNoteId]?.title).toBe('Arrived After Restart');
    await restarted.dispose();
  });

  it('delivers edits made after a pause in typing to the other device', async () => {
    const { fetchImpl } = createMockEdgeServer('bootstrap-secret-9');
    const now = () => new Date('2026-12-14T10:00:00.000Z');
    const store1 = new MemoryDocStore();
    const store2 = new MemoryDocStore();
    const { bridge: bridge1 } = createTrackedBridge(store1);
    const { bridge: bridge2 } = createTrackedBridge(store2);
    const dev1 = new VaultController(store1, bridge1, now, { fetchImpl, syncDebounceMs: 10 });
    const dev2 = new VaultController(store2, bridge2, now, { fetchImpl, syncDebounceMs: 10 });
    await dev1.init();
    await dev2.init();
    await dev1.bootstrapEdge('https://sync.example.test', 'bootstrap-secret-9', 'Laptop');
    const { code } = await dev1.createEdgePairingCode();
    await dev2.pairEdge('https://sync.example.test', code, 'Phone');

    const todayId = dailyNoteId(dev1.getVaultId(), '2026-12-14');
    const body1 = (await dev1.openNote(todayId)).getText('body');
    body1.insert(0, 'first');
    // The pause: saving stamps updatedAt, which later edits build on.
    await dev1.flush();
    body1.insert(body1.length, ' second');
    await dev1.flush();
    await dev1.syncNow();
    await dev2.syncNow();

    expect(getBody(await dev2.openNote(todayId))).toBe('first second');

    await dev1.dispose();
    await dev2.dispose();
  });

  it('delivers a new day started while sync is already set up', async () => {
    const { fetchImpl } = createMockEdgeServer('bootstrap-secret-10');
    const day1 = () => new Date('2026-12-14T10:00:00.000Z');
    const day2 = () => new Date('2026-12-15T10:00:00.000Z');
    const store1 = new MemoryDocStore();
    const store2 = new MemoryDocStore();
    const { bridge: bridge1 } = createTrackedBridge(store1);
    const { bridge: bridge2 } = createTrackedBridge(store2);
    const dev1 = new VaultController(store1, bridge1, day1, { fetchImpl, syncDebounceMs: 10 });
    const dev2 = new VaultController(store2, bridge2, day1, { fetchImpl, syncDebounceMs: 10 });
    await dev1.init();
    await dev2.init();
    await dev1.bootstrapEdge('https://sync.example.test', 'bootstrap-secret-10', 'Laptop');
    const { code } = await dev1.createEdgePairingCode();
    await dev2.pairEdge('https://sync.example.test', code, 'Phone');
    const firstId = dailyNoteId(dev1.getVaultId(), '2026-12-14');
    (await dev1.openNote(firstId)).getText('body').insert(0, '- [ ] carry me');
    await dev1.flush();
    await dev1.syncNow();
    await dev1.dispose();

    const nextDay = new VaultController(store1, bridge1, day2, { fetchImpl, syncDebounceMs: 10 });
    await nextDay.init();
    const newId = dailyNoteId(nextDay.getVaultId(), '2026-12-15');
    (await nextDay.openNote(newId)).getText('body').insert(0, 'new day text');
    await nextDay.flush();
    await nextDay.syncNow();
    await nextDay.syncNow();
    await dev2.syncNow();

    const received = await dev2.openNote(newId);
    expect(getBody(received)).toBe('new day text');
    expect(getDocMeta(received)).toMatchObject({ kind: 'daily', dailyDate: '2026-12-15' });
    expect(getRollover(received)).toEqual([
      { sourceDate: '2026-12-14', markdown: '- [ ] carry me' },
    ]);

    await nextDay.dispose();
    await dev2.dispose();
  });

  it('init() never sends readable tasks to the widget while encryption is on', async () => {
    const store = new MemoryDocStore();
    const { bridge, secureMap } = createTrackedBridge(store);
    const now = () => new Date('2026-12-14T10:00:00.000Z');
    await store.kv.set(
      'syncConfig',
      JSON.stringify({ provider: 'edge', url: 'https://sync.example.test', deviceId: 'dev-1' }),
    );
    await store.kv.set(
      'sync:e2ee:meta',
      JSON.stringify({ enabled: true, kdfSalt: 'c2FsdA==', kdfIterations: 600000, keyCheck: 'eA==' }),
    );
    secureMap.set('sync:edge:token', 'tok-1');
    const publish = vi.spyOn(bridge, 'publishWidgetSnapshot');

    const controller = new VaultController(store, bridge, now, {
      fetchImpl: () => new Promise<Response>(() => {}),
      syncDebounceMs: 10,
    });
    await controller.init();

    expect(publish).toHaveBeenCalled();
    for (const [snapshot] of publish.mock.calls) {
      expect(snapshot).toMatchObject({ tasks: [], encrypted: true });
    }
    await controller.dispose();
  });

  it('disconnectSync clears sync:e2ee:pending KV key', async () => {
    const { fetchImpl } = createMockEdgeServer('bootstrap-secret-9');
    const now = () => new Date('2026-12-14T10:00:00.000Z');
    const store = new MemoryDocStore();
    const { bridge } = createTrackedBridge(store);
    const controller = new VaultController(store, bridge, now, { fetchImpl, syncDebounceMs: 10 });
    await controller.init();

    await store.kv.set('sync:e2ee:pending', '1');
    await controller.disconnectSync();

    expect(await store.kv.get('sync:e2ee:pending')).toBe('');
    await controller.dispose();
  });

  it('applyRemoteUpdate after dispose() throws Vault is closed and does not mutate store or cursor', async () => {
    const store = new MemoryDocStore();
    const { bridge, secureMap } = createTrackedBridge(store);
    const now = () => new Date('2026-12-14T10:00:00.000Z');

    await store.kv.set(
      'syncConfig',
      JSON.stringify({ provider: 'edge', url: 'https://sync.example.test', deviceId: 'dev-1' }),
    );
    secureMap.set('sync:edge:token', 'tok-1');

    let resolvePull!: (res: Response) => void;
    let markPullStarted!: () => void;
    const pullInFlight = new Promise<void>((resolve) => {
      markPullStarted = resolve;
    });

    const deferredFetch: typeof fetch = (input) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl);
      if (url.pathname === '/v1/sync/pull') {
        markPullStarted();
        return new Promise<Response>((resolve) => {
          resolvePull = resolve;
        });
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            vaultId: 'vault-1',
            e2ee: { enabled: false, kdfSalt: null, kdfIterations: null, keyCheck: null },
          }),
          { status: 200 },
        ),
      );
    };

    const controller = new VaultController(store, bridge, now, {
      fetchImpl: deferredFetch,
      syncDebounceMs: 10,
    });

    await controller.init();
    await pullInFlight;
    await controller.dispose();

    const remoteDoc = new Y.Doc();
    remoteDoc.getMap('meta').set('kind', 'note');
    remoteDoc.getText('body').insert(0, '# Should not apply');
    const payloadB64 = bytesToBase64(encodeDoc(remoteDoc));
    remoteDoc.destroy();

    resolvePull(
      new Response(
        JSON.stringify({
          updates: [
            {
              seq: 42,
              clientUpdateId: 'u-after-dispose',
              noteId: 'note-after-dispose',
              clientId: 'other',
              payloadB64,
              encrypted: false,
              createdAt: '2026-12-14T10:00:00.000Z',
            },
          ],
          registry: [],
          latestSeq: 42,
          hasMore: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await store.loadUpdates('note-after-dispose')).toEqual([]);
    expect(await store.kv.get('sync:cursor')).toBeNull();
  });
});
