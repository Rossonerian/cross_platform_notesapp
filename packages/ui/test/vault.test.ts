import 'fake-indexeddb/auto';
import {
  IndexedDbDocStore,
  applyUpdate,
  createNoteDoc,
  dailyNoteId,
  deriveNoteMeta,
  encodeDoc,
  newId,
  setDocMeta,
  type DocStore,
  type NoteMeta,
  type VaultFile,
} from '@pebble/core';
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { PlatformBridge } from '../src/platform/bridge';
import { createWebPlatformBridge } from '../src/platform/web';
import { VaultController } from '../src/vault/controller';
import { SEED_NOTES } from '../src/vault/seed';

function resetDefaultDb(): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const req = globalThis.indexedDB.deleteDatabase('pebble');
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('Failed to delete test database'));
    req.onblocked = () => resolve();
  });
}

function createTestBridge(
  kv: DocStore['kv'],
  overrides?: Partial<PlatformBridge>,
): PlatformBridge {
  return {
    ...createWebPlatformBridge(kv),
    ...overrides,
  };
}

describe('VaultController unit & integration tests', () => {
  beforeEach(async () => {
    await resetDefaultDb();
  });

  it('seeds demo notes once before Today on fresh vault and skips re-seeding after seededOnce', async () => {
    const now = () => new Date('2026-12-14T09:00:00.000Z');
    const storeA = new IndexedDbDocStore();
    const controllerA = new VaultController(storeA, createTestBridge(storeA.kv), now);
    await controllerA.init();

    expect(await storeA.kv.get('seededOnce')).toBe('true');
    const indexA = controllerA.getIndex();
    for (const seedNote of SEED_NOTES) {
      expect(indexA[seedNote.id]).toBeDefined();
      expect((await controllerA.openNote(seedNote.id)).getMap('meta').get('seed')).toBe(true);
    }

    const todayId = controllerA.getTodayNoteId();
    expect(indexA[todayId]).toBeDefined();
    expect(indexA[todayId]?.kind).toBe('daily');
    expect(indexA[todayId]?.dailyDate).toBe('2026-12-14');

    const todayDoc = await controllerA.openNote(todayId);
    expect(todayDoc.getText('body').toString()).toBe('');

    const cleared = await controllerA.clearDemoNotes();
    expect(cleared).toBe(SEED_NOTES.length);
    await controllerA.dispose();

    const storeB = new IndexedDbDocStore();
    const controllerB = new VaultController(storeB, createTestBridge(storeB.kv), now);
    await controllerB.init();

    const indexB = controllerB.getIndex();
    for (const seedNote of SEED_NOTES) {
      expect(indexB[seedNote.id]?.deletedAt).not.toBeNull();
    }
    await controllerB.dispose();
  });

  it('skips seeding when syncConfig is present on an empty store', async () => {
    const store = new IndexedDbDocStore();
    await store.kv.set('syncConfig', JSON.stringify({ endpoint: 'https://example.invalid' }));
    const controller = new VaultController(
      store,
      createTestBridge(store.kv),
      () => new Date('2026-12-14T09:00:00.000Z'),
    );
    await controller.init();

    expect(await store.kv.get('seededOnce')).toBeNull();
    const index = controller.getIndex();
    for (const seedNote of SEED_NOTES) {
      expect(index[seedNote.id]).toBeUndefined();
    }
    expect(index[controller.getTodayNoteId()]).toBeDefined();

    await controller.dispose();
  });

  it('gates rollover on durable knownDocIds from store.listDocIds() even when metaIndex:v1 is deleted', async () => {
    const storeA = new IndexedDbDocStore();
    const day1 = new Date('2026-12-13T10:00:00.000Z');
    const controllerA = new VaultController(storeA, createTestBridge(storeA.kv), () => day1);
    await controllerA.init();

    const yesterdayId = controllerA.getTodayNoteId();
    const yesterdayDoc = await controllerA.openNote(yesterdayId);
    yesterdayDoc.getText('body').insert(0, '# Yesterday\n\n- [ ] Carry this task forward\n- [x] Done task\n');
    await controllerA.flush();
    await controllerA.dispose();

    // Delete cached metaIndex:v1 so init() must rely on store.listDocIds()
    await storeA.kv.set('metaIndex:v1', '');

    const storeB = new IndexedDbDocStore();
    const day2 = new Date('2026-12-14T10:00:00.000Z');
    const controllerB = new VaultController(storeB, createTestBridge(storeB.kv), () => day2);
    await controllerB.init();

    const todayDoc = await controllerB.openNote(controllerB.getTodayNoteId());
    const carried = todayDoc.getMap('rollover').get('2026-12-13');
    expect(typeof carried).toBe('string');
    expect(carried).toContain('Carry this task forward');
    expect(carried).not.toContain('Done task');

    await controllerB.dispose();
  });

  it('re-imports existing note, Today, and soft-deleted note without duplicating body and restores deletedAt === null in one import transaction', async () => {
    const now = () => new Date('2026-12-14T12:00:00.000Z');
    const store = new IndexedDbDocStore();
    const controller = new VaultController(store, createTestBridge(store.kv), now);
    await controller.init();

    const noteId = await controller.createNote('note', 'Existing Note');
    const noteDoc = await controller.openNote(noteId);
    noteDoc.getText('body').insert(noteDoc.getText('body').length, 'Initial line');

    const deletedId = await controller.createNote('card', 'Deleted Card');
    await controller.setNoteMeta(deletedId, { deletedAt: '2026-12-13T00:00:00.000Z' });
    expect(controller.getIndex()[deletedId]?.deletedAt).toBe('2026-12-13T00:00:00.000Z');

    const deletedDoc = await controller.openNote(deletedId);
    let deletedTxCount = 0;
    const onDeletedTx = (tr: Y.Transaction): void => {
      if (tr.origin === 'import') {
        deletedTxCount++;
      }
    };
    deletedDoc.on('afterTransaction', onDeletedTx);

    const files: VaultFile[] = [
      {
        path: 'notes/existing-note.md',
        content: [
          '---',
          `id: ${noteId}`,
          'kind: note',
          'createdAt: 2026-12-10T00:00:00.000Z',
          'updatedAt: 2026-12-14T11:00:00.000Z',
          '---',
          '# Existing Note',
          '',
          'Updated imported body',
        ].join('\n'),
      },
      {
        path: 'daily/2026/2026-12-14.md',
        content: [
          '---',
          'kind: daily',
          'dailyDate: 2026-12-14',
          'createdAt: 2026-12-14T00:00:00.000Z',
          'updatedAt: 2026-12-14T11:00:00.000Z',
          '---',
          '## Carried from 2026-12-13',
          '',
          '- [ ] Imported carried task',
          '',
          '<!-- pebble:end-carried -->',
          '',
          'Today imported body',
        ].join('\n'),
      },
      {
        path: 'cards/deleted-card.md',
        content: [
          '---',
          `id: ${deletedId}`,
          'kind: card',
          'createdAt: 2026-12-10T00:00:00.000Z',
          'updatedAt: 2026-12-14T11:00:00.000Z',
          '---',
          '# Deleted Card',
          '',
          'Restored content',
        ].join('\n'),
      },
    ];

    const res = await controller.importFiles(files);
    deletedDoc.off('afterTransaction', onDeletedTx);

    expect(res).toEqual({ imported: 3, skipped: 0 });
    expect(noteDoc.getText('body').toString()).toBe('# Existing Note\n\nUpdated imported body');
    expect(noteDoc.getText('body').toString()).not.toContain('Initial line');

    const todayDoc = await controller.openNote(controller.getTodayNoteId());
    expect(todayDoc.getText('body').toString()).toBe('Today imported body');
    expect(todayDoc.getMap('rollover').get('2026-12-13')).toBe('- [ ] Imported carried task');

    expect(deletedTxCount).toBe(1);
    expect(deletedDoc.getMap('meta').get('deletedAt')).toBeNull();
    expect(controller.getIndex()[deletedId]?.deletedAt).toBeNull();
    expect(deletedDoc.getText('body').toString()).toBe('# Deleted Card\n\nRestored content');

    await controller.dispose();
  });

  it('exports closed docs without pinning them and persists lastBackupAt only after saveExport resolves', async () => {
    const store = new IndexedDbDocStore();
    let shouldFailExport = true;
    let exportedFiles: VaultFile[] = [];

    const bridge = createTestBridge(store.kv, {
      async saveExport(files, _suggestedName) {
        if (shouldFailExport) {
          throw new Error('User cancelled or disk full');
        }
        exportedFiles = files;
        return true;
      },
    });

    const controller = new VaultController(
      store,
      bridge,
      () => new Date('2026-12-14T15:00:00.000Z'),
    );
    await controller.init();

    const closedId = await controller.createNote('note', 'Closed Note For Backup');
    const closedDoc = await controller.openNote(closedId);
    closedDoc.getText('body').insert(closedDoc.getText('body').length, 'Secret closed body');
    await controller.flush();
    controller.closeNote(closedId);

    await expect(controller.exportBackupZip()).rejects.toThrow('User cancelled or disk full');
    expect(controller.getLastBackupAt()).toBeNull();
    expect(await store.kv.get('lastBackupAt')).toBeNull();

    shouldFailExport = false;
    const result = await controller.exportBackupZip();
    expect(result).not.toBeNull();
    if (!result) throw new Error('Expected exportBackupZip to return a result');
    expect(result.count).toBeGreaterThanOrEqual(5);
    expect(controller.getLastBackupAt()).toBe('2026-12-14T15:00:00.000Z');
    expect(await store.kv.get('lastBackupAt')).toBe('2026-12-14T15:00:00.000Z');

    const closedExport = exportedFiles.find((f) => f.content.includes('Secret closed body'));
    expect(closedExport).toBeDefined();

    // Closed doc must not be pinned in openDocs after exportBackupZip
    const openDocsMap = (controller as unknown as { openDocs: Map<string, Y.Doc> }).openDocs;
    expect(openDocsMap.has(closedId)).toBe(false);

    await controller.dispose();
  });

  it('debounces updatedAt writes and flushes immediately on flush()', async () => {
    let currentTime = new Date('2026-12-14T10:00:00.000Z');
    const store = new IndexedDbDocStore();
    const controller = new VaultController(store, createTestBridge(store.kv), () => currentTime);
    await controller.init();

    const noteId = await controller.createNote('note', 'Debounce Test');
    await controller.flush();
    const initialUpdatedAt = controller.getIndex()[noteId]?.updatedAt;
    expect(initialUpdatedAt).toBe('2026-12-14T10:00:00.000Z');

    const doc = await controller.openNote(noteId);

    // Ignored origin ('remote') must not mark dirtyUpdatedAt
    currentTime = new Date('2026-12-14T10:05:00.000Z');
    doc.transact(() => {
      doc.getText('body').insert(doc.getText('body').length, 'remote edit');
    }, 'remote');
    await controller.flush();
    expect(doc.getMap('meta').get('updatedAt')).toBe('2026-12-14T10:00:00.000Z');

    // User edit schedules debounced updatedAt and flush() writes it immediately
    currentTime = new Date('2026-12-14T10:10:00.000Z');
    doc.getText('body').insert(doc.getText('body').length, ' user edit');
    expect(doc.getMap('meta').get('updatedAt')).toBe('2026-12-14T10:00:00.000Z');

    await controller.flush();
    expect(doc.getMap('meta').get('updatedAt')).toBe('2026-12-14T10:10:00.000Z');
    expect(controller.getIndex()[noteId]?.updatedAt).toBe('2026-12-14T10:10:00.000Z');

    // Verify debounce fires automatically after ~500ms without explicit flush()
    currentTime = new Date('2026-12-14T10:15:00.000Z');
    doc.getText('body').insert(doc.getText('body').length, ' debounced');
    await new Promise<void>((resolve) => setTimeout(resolve, 650));
    expect(doc.getMap('meta').get('updatedAt')).toBe('2026-12-14T10:15:00.000Z');

    await controller.dispose();
  });

  it('initializes a 1,000-note vault index quickly from metaIndex:v1', async () => {
    const store = new IndexedDbDocStore();
    const vaultId = newId();
    const ts = '2026-12-14T08:00:00.000Z';
    const index: Record<string, NoteMeta> = {};

    await store.kv.set('vaultId', vaultId);
    await store.kv.set('seededOnce', 'true');
    await store.kv.set('firstLaunchAt', ts);

    const writes: Array<Promise<void>> = [];
    for (let i = 0; i < 1000; i++) {
      const id = newId();
      const doc = createNoteDoc({ kind: i % 2 === 0 ? 'card' : 'note', createdAt: ts });
      doc.transact(() => {
        doc.getText('body').insert(0, `# Note ${i}\n\nBody for note ${i} #bench`);
        setDocMeta(doc, { updatedAt: ts });
      }, 'seed');
      const update = encodeDoc(doc);
      index[id] = deriveNoteMeta(doc, id);
      doc.destroy();
      writes.push(store.appendUpdate(id, update));
    }
    await Promise.all(writes);
    await store.kv.set('metaIndex:v1', JSON.stringify(index));

    // Also verify today daily note id can be created cleanly alongside 1,000 docs
    const todayId = dailyNoteId(vaultId, '2026-12-14');
    const tempToday = new Y.Doc();
    applyUpdate(tempToday, encodeDoc(createNoteDoc({ kind: 'daily', dailyDate: '2026-12-14', createdAt: ts })), 'seed');
    await store.appendUpdate(todayId, encodeDoc(tempToday));
    tempToday.destroy();

    const controller = new VaultController(
      store,
      createTestBridge(store.kv),
      () => new Date('2026-12-14T09:00:00.000Z'),
    );

    const start = performance.now();
    await controller.init();
    const elapsedMs = performance.now() - start;

    expect(Object.keys(controller.getIndex()).length).toBeGreaterThanOrEqual(1000);
    expect(elapsedMs).toBeLessThan(1500);

    await controller.dispose();
  }, 30000);

  it('drainInbox acks only after flush succeeds and leaves items unacked if flush throws', async () => {
    const store = new IndexedDbDocStore();
    const acked: string[][] = [];
    const items = [
      { id: 'cap-1', text: '- [ ] Inbox item 1', capturedAt: '2026-12-14T09:01:00.000Z', source: 'test' },
      { id: 'cap-2', text: 'Quick thought', capturedAt: '2026-12-14T09:02:00.000Z', source: 'test' },
    ];
    const bridge = createTestBridge(store.kv, {
      async drainCaptureInbox() {
        return items;
      },
      async ackCaptureInbox(ids) {
        acked.push(ids);
      },
    });
    const controller = new VaultController(store, bridge, () => new Date('2026-12-14T09:05:00.000Z'));
    await controller.init();

    // init() drained and acked after flush
    expect(acked).toEqual([['cap-1', 'cap-2']]);
    const todayDoc = await controller.openNote(controller.getTodayNoteId());
    expect(todayDoc.getText('body').toString()).toContain('- [ ] Inbox item 1');
    expect(todayDoc.getText('body').toString()).toContain('Quick thought');

    // Simulate flush() failure on next drain
    acked.length = 0;
    const origFlush = controller.flush.bind(controller);
    controller.flush = async () => {
      throw new Error('Disk full');
    };
    await expect(controller.drainInbox()).rejects.toThrow('Disk full');
    expect(acked).toEqual([]);

    controller.flush = origFlush;
    await controller.dispose();
  });

  it('serializes concurrent drainInbox calls via drainInFlight', async () => {
    const store = new IndexedDbDocStore();
    let drainCalls = 0;
    const holder: { fn?: () => void } = {};
    const acked: string[][] = [];
    const bridge = createTestBridge(store.kv, {
      async drainCaptureInbox() {
        drainCalls += 1;
        if (drainCalls === 1) {
          return [];
        }
        await new Promise<void>((resolve) => {
          holder.fn = resolve;
        });
        return [{ id: 'cap-serial', text: 'Serial capture', capturedAt: '2026-12-14T09:10:00.000Z', source: 'test' }];
      },
      async ackCaptureInbox(ids) {
        acked.push(ids);
      },
    });
    const controller = new VaultController(store, bridge, () => new Date('2026-12-14T09:10:00.000Z'));
    await controller.init();

    const p1 = controller.drainInbox();
    const p2 = controller.drainInbox();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(drainCalls).toBe(2);
    holder.fn?.();

    const [c1, c2] = await Promise.all([p1, p2]);
    expect(c1).toBe(1);
    expect(c2).toBe(1);
    expect(acked).toEqual([['cap-serial']]);

    await controller.dispose();
  });

  it('appendQuickCapture appends to Today and flushes', async () => {
    const store = new IndexedDbDocStore();
    const controller = new VaultController(
      store,
      createTestBridge(store.kv),
      () => new Date('2026-12-14T11:00:00.000Z'),
    );
    await controller.init();

    await controller.appendQuickCapture('Captured from modal');
    const todayDoc = await controller.openNote(controller.getTodayNoteId());
    expect(todayDoc.getText('body').toString()).toContain('Captured from modal');

    await controller.dispose();
  });

  it('exportBackupZip returns null and preserves lastBackupAt when saveExport returns false', async () => {
    const store = new IndexedDbDocStore();
    const bridge = createTestBridge(store.kv, {
      async saveExport() {
        return false;
      },
    });
    const controller = new VaultController(
      store,
      bridge,
      () => new Date('2026-12-14T12:00:00.000Z'),
    );
    await controller.init();

    const result = await controller.exportBackupZip();
    expect(result).toBeNull();
    expect(controller.getLastBackupAt()).toBeNull();
    expect(await store.kv.get('lastBackupAt')).toBeNull();

    await controller.dispose();
  });

  it('opens the daily note for a link to its date, even when that day has a title', async () => {
    const store = new IndexedDbDocStore();
    const controller = new VaultController(
      store,
      createTestBridge(store.kv),
      () => new Date('2026-12-14T12:00:00.000Z'),
    );
    await controller.init();
    const todayId = controller.getTodayNoteId();
    const doc = await controller.openNote(todayId);
    doc.getText('body').insert(0, 'Some first line');
    await controller.flush();
    expect(await controller.openOrCreateByTitle(controller.getTodayDate())).toBe(todayId);
    await controller.dispose();
  });

  it('empties non-empty sync:outbox:v1 at init without syncConfig and keeps it when syncConfig exists', async () => {
    const storeNoConfig = new IndexedDbDocStore();
    await storeNoConfig.kv.set('sync:outbox:v1', JSON.stringify({ 'old-note': ['AQ=='] }));
    const controllerNoConfig = new VaultController(
      storeNoConfig,
      createTestBridge(storeNoConfig.kv),
      () => new Date('2026-12-14T12:00:00.000Z'),
    );
    await controllerNoConfig.init();
    expect(await storeNoConfig.kv.get('sync:outbox:v1')).toBe('');
    await controllerNoConfig.dispose();

    await resetDefaultDb();

    const storeWithConfig = new IndexedDbDocStore();
    const preservedOutbox = JSON.stringify({ 'queued-note': ['AQ=='] });
    await storeWithConfig.kv.set(
      'syncConfig',
      JSON.stringify({ provider: 'edge', url: 'https://sync.example.com' }),
    );
    await storeWithConfig.kv.set('sync:outbox:v1', preservedOutbox);
    const offlineFetch: typeof fetch = async () => {
      throw new Error('offline');
    };
    const controllerWithConfig = new VaultController(
      storeWithConfig,
      createTestBridge(storeWithConfig.kv),
      () => new Date('2026-12-14T12:00:00.000Z'),
      { fetchImpl: offlineFetch },
    );
    await controllerWithConfig.init();
    // Kept as it was; the new Today note is queued next to it.
    const outbox = JSON.parse((await storeWithConfig.kv.get('sync:outbox:v1')) ?? '{}') as Record<
      string,
      string[]
    >;
    const todayId = controllerWithConfig.getTodayNoteId();
    expect(outbox['queued-note']).toEqual(['AQ==']);
    expect(Object.keys(outbox).sort()).toEqual(['queued-note', todayId].sort());
    await controllerWithConfig.dispose();
  });

  it('connecting after offline edits via bootstrapEdge pushes all notes and clears sync:needsFullEnqueue', async () => {
    const store = new IndexedDbDocStore();
    const pushedNoteIds = new Set<string>();

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/pair/create')) {
        return new Response(
          JSON.stringify({
            code: '123456',
            vaultId: 'unused',
            expiresAt: '2026-12-15T00:00:00.000Z',
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/pair/claim')) {
        return new Response(
          JSON.stringify({
            token: 'tok-1',
            deviceId: 'dev-1',
            vaultId: 'vault-1',
            e2ee: { enabled: false, kdfSalt: null, kdfIterations: null, keyCheck: null },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/v1/sync/pull')) {
        return new Response(
          JSON.stringify({ updates: [], registry: [], latestSeq: 0, hasMore: false }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/sync/push')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          updates?: Array<{ clientUpdateId: string; noteId: string }>;
        };
        const ackIds: string[] = [];
        for (const u of body.updates ?? []) {
          pushedNoteIds.add(u.noteId);
          ackIds.push(u.clientUpdateId);
        }
        return new Response(JSON.stringify({ ackIds, latestSeq: 1 }), { status: 200 });
      }
      if (url.endsWith('/v1/vault')) {
        return new Response(
          JSON.stringify({
            vaultId: 'vault-1',
            e2ee: { enabled: false, kdfSalt: null, kdfIterations: null, keyCheck: null },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const controller = new VaultController(
      store,
      createTestBridge(store.kv),
      () => new Date('2026-12-14T12:00:00.000Z'),
      { fetchImpl: mockFetch, syncDebounceMs: 60_000 },
    );
    await controller.init();

    const offlineNoteId = await controller.createNote('note', 'Offline Note');
    const offlineDoc = await controller.openNote(offlineNoteId);
    offlineDoc.getText('body').insert(offlineDoc.getText('body').length, 'Written offline');
    const todayId = controller.getTodayNoteId();
    const todayDoc = await controller.openNote(todayId);
    todayDoc.getText('body').insert(0, 'Today offline edit');
    await controller.flush();

    // Local mode must not write to sync:outbox:v1
    expect(await store.kv.get('sync:outbox:v1')).toBeNull();

    await controller.bootstrapEdge('https://sync.example.com', 'bootstrap-secret', 'Mac');

    expect(pushedNoteIds.has(offlineNoteId)).toBe(true);
    expect(pushedNoteIds.has(todayId)).toBe(true);
    expect(await store.kv.get('sync:needsFullEnqueue')).toBe('');

    await controller.disconnectSync();
    expect(await store.kv.get('sync:needsFullEnqueue')).toBe('');
    await controller.dispose();
  });

  it('pairEdge adopts new vaultId without pushing old daily note IDs', async () => {
    const store = new IndexedDbDocStore();
    const pushedNoteIds = new Set<string>();
    const remoteVaultId = newId();

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/pair/claim')) {
        return new Response(
          JSON.stringify({
            token: 'tok-2',
            deviceId: 'dev-2',
            vaultId: remoteVaultId,
            e2ee: { enabled: false, kdfSalt: null, kdfIterations: null, keyCheck: null },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/v1/sync/pull')) {
        return new Response(
          JSON.stringify({ updates: [], registry: [], latestSeq: 0, hasMore: false }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/sync/push')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          updates?: Array<{ clientUpdateId: string; noteId: string }>;
        };
        const ackIds: string[] = [];
        for (const u of body.updates ?? []) {
          pushedNoteIds.add(u.noteId);
          ackIds.push(u.clientUpdateId);
        }
        return new Response(JSON.stringify({ ackIds, latestSeq: 1 }), { status: 200 });
      }
      if (url.endsWith('/v1/vault')) {
        return new Response(
          JSON.stringify({
            vaultId: remoteVaultId,
            e2ee: { enabled: false, kdfSalt: null, kdfIterations: null, keyCheck: null },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const controller = new VaultController(
      store,
      createTestBridge(store.kv),
      () => new Date('2026-12-14T12:00:00.000Z'),
      { fetchImpl: mockFetch, syncDebounceMs: 60_000 },
    );
    await controller.init();

    const oldTodayId = controller.getTodayNoteId();
    const oldTodayDoc = await controller.openNote(oldTodayId);
    oldTodayDoc.getText('body').insert(0, 'Local today content');
    await controller.flush();

    await controller.pairEdge('https://sync.example.com', 'PAIR12', 'Phone');

    const newTodayId = dailyNoteId(remoteVaultId, '2026-12-14');
    expect(pushedNoteIds.has(oldTodayId)).toBe(false);
    expect(pushedNoteIds.has(newTodayId)).toBe(true);
    expect(await store.kv.get('sync:needsFullEnqueue')).toBe('');

    await controller.dispose();
  });

  it('flush() repairs pending outbox updates after an enqueue KV failure', async () => {
    const store = new IndexedDbDocStore();
    const pushedBodies: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/v1/pair/create')) {
        return new Response(
          JSON.stringify({
            code: '123456',
            vaultId: 'v1',
            expiresAt: '2026-12-15T00:00:00.000Z',
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/pair/claim')) {
        return new Response(
          JSON.stringify({
            token: 'tok-3',
            deviceId: 'dev-3',
            vaultId: 'v1',
            e2ee: { enabled: false, kdfSalt: null, kdfIterations: null, keyCheck: null },
          }),
          { status: 200 },
        );
      }
      if (url.includes('/v1/sync/pull')) {
        return new Response(
          JSON.stringify({ updates: [], registry: [], latestSeq: 0, hasMore: false }),
          { status: 200 },
        );
      }
      if (url.endsWith('/v1/sync/push')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          updates?: Array<{ clientUpdateId: string; noteId: string; payloadB64: string }>;
        };
        const ackIds: string[] = [];
        for (const u of body.updates ?? []) {
          ackIds.push(u.clientUpdateId);
          const doc = new Y.Doc();
          const bytes = Uint8Array.from(atob(u.payloadB64), (c) => c.charCodeAt(0));
          Y.applyUpdate(doc, bytes);
          pushedBodies.push(doc.getText('body').toString());
          doc.destroy();
        }
        return new Response(JSON.stringify({ ackIds, latestSeq: 1 }), { status: 200 });
      }
      if (url.endsWith('/v1/vault')) {
        return new Response(
          JSON.stringify({
            vaultId: 'v1',
            e2ee: { enabled: false, kdfSalt: null, kdfIterations: null, keyCheck: null },
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const controller = new VaultController(
      store,
      createTestBridge(store.kv),
      () => new Date('2026-12-14T12:00:00.000Z'),
      { fetchImpl: mockFetch, syncDebounceMs: 60_000 },
    );
    await controller.init();
    await controller.bootstrapEdge('https://sync.example.com', 'secret', 'Mac');
    pushedBodies.length = 0;

    // Simulate storage full on sync:outbox:v1 when user edits a note
    let failOutbox = true;
    const origSet = store.kv.set.bind(store.kv);
    store.kv.set = async (k: string, v: string) => {
      if (k === 'sync:outbox:v1' && failOutbox) {
        throw new Error('QuotaExceededError');
      }
      return origSet(k, v);
    };

    const noteId = await controller.createNote('note', 'Queued Repair');
    const noteDoc = await controller.openNote(noteId);
    noteDoc.getText('body').insert(noteDoc.getText('body').length, 'Saved after retry');

    // Allow microtasks for onDocUpdate's async enqueueLocalUpdate rejection to be caught cleanly
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    // Storage space is freed and user clicks "Try again" -> controller.flush()
    failOutbox = false;
    await controller.flush();
    expect(await store.kv.get('sync:outbox:v1')).toContain(noteId);

    await controller.syncNow();
    expect(pushedBodies.some((b) => b.includes('Saved after retry'))).toBe(true);

    await controller.dispose();
  });
});
