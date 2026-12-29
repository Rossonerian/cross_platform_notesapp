import {
  DocRepo,
  HttpSyncAdapter,
  LocalSyncAdapter,
  SupabaseAdapter,
  SyncEngine,
  applyUpdate,
  dailyNoteId,
  deriveNoteMeta,
  drainCapturesInto,
  encodeDoc,
  exportVault,
  extractTasks,
  getBody,
  getDocMeta,
  getRollover,
  importVault,
  localDateString,
  mergeDailyBody,
  newId,
  requestPersistentStorage,
  rollover,
  setDocMeta,
  toggleCarriedTask,
  validateEdgeUrl,
  type DocStore,
  type EdgeDeviceInfo,
  type NoteKind,
  type NoteMeta,
  type NoteRegistryEntry,
  type SupabaseAuthStorage,
  type SyncStatus,
  type VaultFile,
} from '@pebble/core';
import * as Y from 'yjs';
import type { PlatformBridge } from '../platform/bridge';
import { SEED_NOTES } from './seed';

const META_INDEX_KV_KEY = 'metaIndex:v1';
const META_INDEX_DIRTY_KV_KEY = 'metaIndex:dirty';
const VAULT_ID_KV_KEY = 'vaultId';
const FIRST_LAUNCH_KV_KEY = 'firstLaunchAt';
const LAST_BACKUP_KV_KEY = 'lastBackupAt';
const SEEDED_ONCE_KV_KEY = 'seededOnce';
const SYNC_CONFIG_KV_KEY = 'syncConfig';
const LAST_SYNC_AT_KV_KEY = 'lastSyncAt';
const SYNC_CURSOR_KV_KEY = 'sync:cursor';
const SYNC_E2EE_META_KV_KEY = 'sync:e2ee:meta';
const SYNC_E2EE_PENDING_KV_KEY = 'sync:e2ee:pending';
const SYNC_OUTBOX_KV_KEY = 'sync:outbox:v1';
const SYNC_NOTE_COUNTS_KV_KEY = 'sync:note-update-counts';
const SYNC_NEEDS_FULL_ENQUEUE_KV_KEY = 'sync:needsFullEnqueue';
const EDGE_TOKEN_SECURE_KEY = 'sync:edge:token';
const EDGE_DEVICE_ID_SECURE_KEY = 'sync:edge:deviceId';
const E2EE_KEY_SECURE_KEY = 'sync:e2ee:key';
const SUPABASE_KEYS_KV_KEY = 'sync:supabase:keys';

/** Changes that do not count as the user editing the note. */
const IGNORED_ORIGINS = new Set(['load', 'init', 'import', 'seed', 'remote', 'meta-ts']);
/**
 * Changes not queued for sync one by one: already stored or received, or queued as a whole note.
 * Anything else this device writes must be sent, even bookkeeping. Yjs holds back every later
 * edit from a device until it has the earlier ones, so one unsent change hides all that follow.
 */
const UNSENT_ORIGINS = new Set(['load', 'import', 'seed', 'remote']);
const DEBOUNCE_WRITE_MS = 500;
const HYDRATION_BATCH_SIZE = 50;

export type SyncConfig =
  | { provider: 'edge'; url: string; deviceId?: string }
  | { provider: 'supabase'; url: string; anonKey: string };

export interface SyncStatusSnapshot {
  status: SyncStatus;
  lastSyncAt: string | null;
  error: string | null;
  syncConfig: SyncConfig | null;
  e2eeEnabled: boolean;
  e2eeUnlocked: boolean;
}

export interface EnsureNoteInit {
  kind: NoteKind;
  dailyDate?: string;
  body?: string;
  accentColor?: string;
  seed?: boolean;
  createdAt?: string;
  origin?: 'init' | 'seed' | 'user';
}

export class VaultController {
  private readonly store: DocStore;
  private readonly bridge: PlatformBridge;
  private readonly now: () => Date;
  private readonly fetchImpl?: typeof fetch;
  private readonly syncDebounceMs?: number;
  private readonly repo: DocRepo;

  private readonly openDocs = new Map<string, Y.Doc>();
  private readonly observedDocs = new Map<string, () => void>();
  private readonly dirtyUpdatedAt = new Set<string>();
  private readonly indexSubscribers = new Set<(index: Record<string, NoteMeta>) => void>();
  private readonly syncSubscribers = new Set<(snapshot: SyncStatusSnapshot) => void>();
  private syncEngine: SyncEngine;

  private knownDocIds = new Set<string>();
  private metaIndex: Record<string, NoteMeta> = {};
  private metaIndexDirty = false;
  private vaultId = '';
  private firstLaunchAt = '';
  private lastBackupAt: string | null = null;
  private syncConfig: SyncConfig | null = null;
  private edgeAdapter: HttpSyncAdapter | null = null;
  private supabaseAdapter: SupabaseAdapter | null = null;
  private syncStatus: SyncStatus = 'disabled';
  private lastSyncAt: string | null = null;
  private syncError: string | null = null;

  private writeTimer: ReturnType<typeof setTimeout> | null = null;
  private hydrationTimer: ReturnType<typeof setTimeout> | null = null;
  private drainInFlight: Promise<number> | null = null;
  /** Notes whose stored index entry is out of date; persisted so a kill cannot leave it stale. */
  private readonly dirtyIndexIds = new Set<string>();
  private saveError: string | null = null;
  private readonly saveErrorSubscribers = new Set<(message: string | null) => void>();
  private disposed = false;

  constructor(
    store: DocStore,
    bridge: PlatformBridge,
    now?: () => Date,
    opts?: { fetchImpl?: typeof fetch; syncDebounceMs?: number },
  ) {
    this.store = store;
    this.bridge = bridge;
    this.now = now ?? (() => new Date());
    this.fetchImpl = opts?.fetchImpl;
    this.syncDebounceMs = opts?.syncDebounceMs;
    this.repo = new DocRepo(store, { onSaveError: (message) => this.setSaveError(message) });
    this.syncEngine = this.createSyncEngine();
  }

  private createSyncEngine(): SyncEngine {
    return new SyncEngine({
      store: this.store,
      adapter: new LocalSyncAdapter(),
      ...(this.syncDebounceMs !== undefined ? { debounceMs: this.syncDebounceMs } : {}),
      isOnline: () => this.isOnline(),
      applyRemoteUpdate: (noteId, bytes) => this.applyRemoteUpdate(noteId, bytes),
      loadDocSnapshot: (noteId) => this.loadDocSnapshot(noteId),
      getRegistryEntry: (noteId, encrypted) => this.getRegistryEntry(noteId, encrypted),
      listKnownDocIds: async () => [...this.knownDocIds],
      onStatusChange: (status, error) => {
        this.syncStatus = status;
        this.syncError = error ?? null;
        this.notifySyncSubscribers();
      },
      onSyncSuccess: (lastSyncAt) => {
        this.lastSyncAt = lastSyncAt;
        void this.store.kv.set(LAST_SYNC_AT_KV_KEY, lastSyncAt);
        this.notifySyncSubscribers();
      },
    });
  }

  async init(): Promise<void> {
    // 1. Persistent storage best-effort, vaultId, and firstLaunchAt
    await requestPersistentStorage();

    const storedVaultId = await this.store.kv.get(VAULT_ID_KV_KEY);
    if (storedVaultId !== null && storedVaultId.length > 0) {
      this.vaultId = storedVaultId;
    } else {
      this.vaultId = newId();
      await this.store.kv.set(VAULT_ID_KV_KEY, this.vaultId);
    }

    const storedFirstLaunch = await this.store.kv.get(FIRST_LAUNCH_KV_KEY);
    if (storedFirstLaunch !== null && storedFirstLaunch.length > 0) {
      this.firstLaunchAt = storedFirstLaunch;
    } else {
      this.firstLaunchAt = this.now().toISOString();
      await this.store.kv.set(FIRST_LAUNCH_KV_KEY, this.firstLaunchAt);
    }

    // 2. Durable doc IDs + cached metaIndex:v1 + lastBackupAt
    this.knownDocIds = new Set(await this.store.listDocIds());

    const rawIndex = await this.store.kv.get(META_INDEX_KV_KEY);
    if (rawIndex !== null && rawIndex.length > 0) {
      try {
        const parsed = JSON.parse(rawIndex) as unknown;
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.metaIndex = parsed as Record<string, NoteMeta>;
        }
      } catch {
        this.metaIndex = {};
      }
    }
    const rawDirty = await this.store.kv.get(META_INDEX_DIRTY_KV_KEY);
    if (rawDirty !== null && rawDirty.length > 0) {
      for (const id of rawDirty.split(',')) {
        delete this.metaIndex[id];
      }
    }

    this.lastBackupAt = await this.store.kv.get(LAST_BACKUP_KV_KEY);
    const storedLastSyncAt = await this.store.kv.get(LAST_SYNC_AT_KV_KEY);
    this.lastSyncAt = storedLastSyncAt && storedLastSyncAt.length > 0 ? storedLastSyncAt : null;

    // 3. Seed demo notes only on fresh empty vault before first seed
    const seededOnce = await this.store.kv.get(SEEDED_ONCE_KV_KEY);
    const rawSyncConfig = await this.store.kv.get(SYNC_CONFIG_KV_KEY);
    const hasSyncConfig = rawSyncConfig !== null && rawSyncConfig.length > 0;
    if (!hasSyncConfig) {
      const existingOutbox = await this.store.kv.get(SYNC_OUTBOX_KV_KEY);
      if (existingOutbox !== null && existingOutbox.length > 0) {
        await this.store.kv.set(SYNC_OUTBOX_KV_KEY, '').catch(() => {
          // Only frees space: a full disk must not stop the app from opening
        });
      }
    }
    if (this.knownDocIds.size === 0 && seededOnce !== 'true' && !hasSyncConfig) {
      const seedTs = this.now().toISOString();
      for (const seedNote of SEED_NOTES) {
        await this.ensureInitialized(seedNote.id, {
          kind: seedNote.kind,
          ...(seedNote.accentColor !== undefined ? { accentColor: seedNote.accentColor } : {}),
          body: seedNote.body,
          seed: true,
          createdAt: seedTs,
          origin: 'seed',
        });
      }
      await this.store.kv.set(SEEDED_ONCE_KV_KEY, 'true');
    }

    // Known before anything is saved, so readable tasks never reach the home screen widget
    if (hasSyncConfig) {
      await this.syncEngine.hydrateE2eeState();
    }

    // Restored before Today is prepared, so a new day, rollover and captures are queued for sync
    if (hasSyncConfig && rawSyncConfig !== null) {
      await this.restoreSyncAdapter(rawSyncConfig);
    }

    // 4. Open / initialize Today
    const todayDate = this.getTodayDate();
    const todayId = dailyNoteId(this.vaultId, todayDate);
    const todayDoc = await this.ensureInitialized(todayId, {
      kind: 'daily',
      dailyDate: todayDate,
      createdAt: this.now().toISOString(),
      origin: 'init',
    });

    // 5. Rollover from most recent prior daily note + drain capture inbox
    await this.runRolloverWithDoc(todayDoc, todayDate);
    try {
      await this.drainInbox();
      await this.flush();
    } catch {
      // Existing notes must stay readable when saving fails; the save-error banner reports it.
      // Captures are not acknowledged, so they are drained again later.
    }
    this.notifyIndexSubscribers();

    // 6. Hydrate any knownDocIds missing from metaIndex in idle 50-doc batches
    this.scheduleIdleHydration();

    // 7. Trigger initial sync when online
    if (this.syncConfig && this.isOnline()) {
      void this.syncNow().catch(() => {
        // The engine reports the error
      });
    }
  }

  async ensureInitialized(id: string, init: EnsureNoteInit): Promise<Y.Doc> {
    const doc = await this.openNote(id);

    if (!doc.getMap('meta').has('kind')) {
      const ts = init.createdAt ?? this.now().toISOString();
      const origin = init.origin ?? 'user';

      doc.transact(() => {
        const meta = doc.getMap('meta');
        meta.set('kind', init.kind);
        if (init.dailyDate !== undefined) {
          meta.set('dailyDate', init.dailyDate);
        }
        meta.set('pinned', false);
        meta.set('archived', false);
        if (init.accentColor !== undefined) {
          meta.set('accentColor', init.accentColor);
        }
        meta.set('createdAt', ts);
        meta.set('updatedAt', ts);
        meta.set('deletedAt', null);
        meta.set('seed', init.seed ?? false);
        meta.set('fmTags', []);

        if (init.kind !== 'daily' && init.body !== undefined && init.body.length > 0) {
          doc.getText('body').insert(0, init.body);
        }
      }, origin);

      this.knownDocIds.add(id);
      this.refreshMetaIndex(id, doc);
      this.metaIndexDirty = true;
      this.scheduleWrite();
      this.notifyIndexSubscribers();
    } else {
      this.knownDocIds.add(id);
      if (this.metaIndex[id] === undefined) {
        this.refreshMetaIndex(id, doc);
        this.metaIndexDirty = true;
        this.scheduleWrite();
        this.notifyIndexSubscribers();
      }
    }

    return doc;
  }

  async openNote(id: string): Promise<Y.Doc> {
    const doc = await this.repo.open(id);
    this.openDocs.set(id, doc);
    this.attachObservers(id, doc);

    if (doc.getMap('meta').has('kind')) {
      this.knownDocIds.add(id);
      if (this.metaIndex[id] === undefined) {
        this.refreshMetaIndex(id, doc);
      }
    }

    return doc;
  }

  closeNote(id: string): void {
    const unobserve = this.observedDocs.get(id);
    if (unobserve) {
      unobserve();
      this.observedDocs.delete(id);
    }
    this.openDocs.delete(id);
    this.repo.close(id);
  }

  async createNote(kind: 'card' | 'note', title?: string): Promise<string> {
    const id = newId();
    const trimmed = title?.trim();
    const body = trimmed !== undefined && trimmed.length > 0 ? `# ${trimmed}\n\n` : '';
    await this.ensureInitialized(id, {
      kind,
      body,
      seed: false,
      createdAt: this.now().toISOString(),
      origin: 'user',
    });
    return id;
  }

  async openOrCreateByTitle(title: string): Promise<string> {
    const normalized = title.trim().toLowerCase();
    for (const meta of Object.values(this.metaIndex)) {
      const matches =
        meta.title.trim().toLowerCase() === normalized || meta.dailyDate === normalized;
      if (meta.deletedAt === null && matches) {
        return meta.id;
      }
    }
    return this.createNote('note', title.trim());
  }

  async setNoteMeta(
    id: string,
    patch: Partial<{
      pinned: boolean;
      archived: boolean;
      accentColor: string | null;
      deletedAt: string | null;
      fmTags: string[];
    }>,
  ): Promise<void> {
    const doc = await this.openNote(id);
    setDocMeta(doc, {
      ...patch,
      updatedAt: this.now().toISOString(),
    });
    this.refreshMetaIndex(id, doc);
    this.metaIndexDirty = true;
    this.scheduleWrite();
    this.notifyIndexSubscribers();
  }

  async toggleCarried(date: string, sourceDate: string, line: number): Promise<void> {
    const id = dailyNoteId(this.vaultId, date);
    const doc = await this.openNote(id);
    toggleCarriedTask(doc, sourceDate, line);
    this.refreshMetaIndex(id, doc);
    this.metaIndexDirty = true;
    this.scheduleWrite();
    this.notifyIndexSubscribers();
  }

  async clearDemoNotes(): Promise<number> {
    const ts = this.now().toISOString();
    let cleared = 0;

    for (const id of this.knownDocIds) {
      const openDoc = this.openDocs.get(id);
      if (openDoc) {
        const meta = getDocMeta(openDoc);
        if (meta.seed && meta.deletedAt === null) {
          setDocMeta(openDoc, { deletedAt: ts, updatedAt: ts });
          this.refreshMetaIndex(id, openDoc);
          cleared++;
        }
        continue;
      }

      let isActiveSeed = false;
      const tempDoc = new Y.Doc();
      try {
        const updates = await this.store.loadUpdates(id);
        for (const update of updates) {
          applyUpdate(tempDoc, update, 'load');
        }
        if (tempDoc.getMap('meta').has('kind')) {
          const meta = getDocMeta(tempDoc);
          isActiveSeed = meta.seed && meta.deletedAt === null;
        }
      } catch {
        // Skip a note that cannot be read
      } finally {
        tempDoc.destroy();
      }

      if (isActiveSeed) {
        const doc = await this.openNote(id);
        setDocMeta(doc, { deletedAt: ts, updatedAt: ts });
        this.refreshMetaIndex(id, doc);
        cleared++;
      }
    }

    if (cleared > 0) {
      this.metaIndexDirty = true;
      await this.flush();
      this.notifyIndexSubscribers();
    }

    return cleared;
  }

  async runRolloverForToday(): Promise<{
    status: 'rolled' | 'already' | 'no-source';
    sourceDate?: string;
  }> {
    const todayDate = this.getTodayDate();
    const todayId = dailyNoteId(this.vaultId, todayDate);
    const todayDoc = await this.ensureInitialized(todayId, {
      kind: 'daily',
      dailyDate: todayDate,
      createdAt: this.now().toISOString(),
      origin: 'init',
    });
    const result = await this.runRolloverWithDoc(todayDoc, todayDate);
    if (result.status === 'rolled') {
      await this.flush();
      this.notifyIndexSubscribers();
    }
    await this.publishWidgetSafe();
    return result;
  }

  async drainInbox(): Promise<number> {
    if (this.drainInFlight !== null) {
      return this.drainInFlight;
    }
    const run = this.performDrainInbox().finally(() => {
      if (this.drainInFlight === run) {
        this.drainInFlight = null;
      }
    });
    this.drainInFlight = run;
    return run;
  }

  private async performDrainInbox(): Promise<number> {
    const captures = await this.bridge.drainCaptureInbox();
    if (captures.length === 0) {
      return 0;
    }

    const todayDate = this.getTodayDate();
    const todayId = dailyNoteId(this.vaultId, todayDate);
    const todayDoc = await this.ensureInitialized(todayId, {
      kind: 'daily',
      dailyDate: todayDate,
      createdAt: this.now().toISOString(),
      origin: 'init',
    });
    await this.runRolloverWithDoc(todayDoc, todayDate);

    drainCapturesInto(todayDoc, captures);
    this.refreshMetaIndex(todayId, todayDoc);
    this.metaIndexDirty = true;
    await this.flush();
    await this.bridge.ackCaptureInbox?.(captures.map((c) => c.id));
    await this.publishWidgetSafe();
    this.notifyIndexSubscribers();
    return captures.length;
  }

  async appendQuickCapture(text: string): Promise<void> {
    const todayDate = this.getTodayDate();
    const todayId = dailyNoteId(this.vaultId, todayDate);
    const todayDoc = await this.ensureInitialized(todayId, {
      kind: 'daily',
      dailyDate: todayDate,
      createdAt: this.now().toISOString(),
      origin: 'init',
    });
    await this.runRolloverWithDoc(todayDoc, todayDate);

    drainCapturesInto(todayDoc, [
      {
        id: globalThis.crypto.randomUUID(),
        text,
        capturedAt: this.now().toISOString(),
        source: 'quick-capture',
      },
    ]);
    this.refreshMetaIndex(todayId, todayDoc);
    this.metaIndexDirty = true;
    await this.flush();
    this.notifyIndexSubscribers();
  }

  async exportBackupZip(): Promise<{
    count: number;
    exportedAt: string;
    unreadable: number;
  } | null> {
    try {
      await this.flush();
    } catch {
      // Open notes are exported from memory, so a full disk must not block a rescue backup.
    }

    // Open notes too: one created while saving fails is not in the store yet.
    const docIds = new Set([...(await this.store.listDocIds()), ...this.openDocs.keys()]);
    const tempDocs: Y.Doc[] = [];
    const docs: Array<{ id: string; doc: Y.Doc }> = [];
    let unreadable = 0;

    try {
      for (const id of docIds) {
        const existingOpen = this.openDocs.get(id);
        if (existingOpen) {
          docs.push({ id, doc: existingOpen });
          continue;
        }

        try {
          const updates = await this.store.loadUpdates(id);
          const tempDoc = new Y.Doc();
          tempDocs.push(tempDoc);
          for (const update of updates) {
            applyUpdate(tempDoc, update, 'load');
          }
          docs.push({ id, doc: tempDoc });
        } catch {
          unreadable++;
        }
      }

      const files = exportVault(docs);
      const suggestedName = `pebble-backup-${localDateString(this.now())}.zip`;
      const saved = await this.bridge.saveExport(files, suggestedName);
      if (!saved) {
        return null;
      }

      const exportedAt = this.now().toISOString();
      try {
        await this.store.kv.set(LAST_BACKUP_KV_KEY, exportedAt);
      } catch {
        // The backup itself was written; only the reminder date is not stored
      }
      this.lastBackupAt = exportedAt;

      return { count: files.length, exportedAt, unreadable };
    } finally {
      for (const tempDoc of tempDocs) {
        tempDoc.destroy();
      }
    }
  }

  async importFiles(files: VaultFile[]): Promise<{ imported: number; skipped: number }> {
    const parsed = importVault(files, this.vaultId);
    let imported = 0;
    let skipped = files.length - parsed.length;
    const importedIds: string[] = [];

    try {
      for (const { id, doc: importedDoc } of parsed) {
        try {
          if (!this.knownDocIds.has(id)) {
            const openDoc = await this.openNote(id);
            applyUpdate(openDoc, encodeDoc(importedDoc), 'import');
            this.knownDocIds.add(id);
            this.refreshMetaIndex(id, openDoc);
          } else {
            const openDoc = await this.openNote(id);
            const localBody = getBody(openDoc);
            let incomingBody = getBody(importedDoc);
            if (getDocMeta(importedDoc).kind === 'daily') {
              // Every device has its own note for a date, so importing another device's
              // backup must add only missing lines, not replace or duplicate existing text.
              incomingBody = mergeDailyBody(localBody, incomingBody);
            }
            const incomingMeta = getDocMeta(importedDoc);
            const incomingRollover = getRollover(importedDoc);

            openDoc.transact(() => {
              const bodyText = openDoc.getText('body');
              if (bodyText.toString() !== incomingBody) {
                bodyText.delete(0, bodyText.length);
                if (incomingBody.length > 0) {
                  bodyText.insert(0, incomingBody);
                }
              }

              const metaMap = openDoc.getMap('meta');
              metaMap.set('kind', incomingMeta.kind);
              if (incomingMeta.dailyDate !== undefined) {
                metaMap.set('dailyDate', incomingMeta.dailyDate);
              }
              metaMap.set('pinned', incomingMeta.pinned);
              metaMap.set('archived', incomingMeta.archived);
              if (incomingMeta.accentColor !== undefined) {
                metaMap.set('accentColor', incomingMeta.accentColor);
              } else {
                metaMap.delete('accentColor');
              }
              metaMap.set('createdAt', incomingMeta.createdAt);
              metaMap.set('updatedAt', incomingMeta.updatedAt);
              metaMap.set('deletedAt', null);
              metaMap.set('seed', false);
              metaMap.set('fmTags', [...incomingMeta.fmTags]);

              const rolloverMap = openDoc.getMap('rollover');
              for (const entry of incomingRollover) {
                if (rolloverMap.get(entry.sourceDate) !== entry.markdown) {
                  rolloverMap.set(entry.sourceDate, entry.markdown);
                }
              }
            }, 'import');

            this.refreshMetaIndex(id, openDoc);
          }
          imported++;
          importedIds.push(id);
        } catch {
          skipped++;
        }
      }
    } finally {
      for (const { doc: importedDoc } of parsed) {
        importedDoc.destroy();
      }
    }

    if (imported > 0) {
      this.metaIndexDirty = true;
      await this.flush();
      this.notifyIndexSubscribers();
      if (this.syncConfig !== null) {
        for (const id of importedIds) {
          const openDoc = this.openDocs.get(id);
          const state = openDoc ? Y.encodeStateAsUpdate(openDoc) : await this.loadDocSnapshot(id);
          if (state && state.length > 0) {
            await this.syncEngine.enqueueLocalUpdate(id, state);
          }
        }
        if (this.isOnline() && this.syncEngine.isUnlocked()) {
          try {
            await this.syncNow();
          } catch {
            // SyncEngine records error status and notifies subscribers
          }
        }
      }
    }

    return { imported, skipped };
  }

  subscribeIndex(fn: (index: Record<string, NoteMeta>) => void): () => void {
    this.indexSubscribers.add(fn);
    return () => {
      this.indexSubscribers.delete(fn);
    };
  }

  getIndex(): Record<string, NoteMeta> {
    return { ...this.metaIndex };
  }

  getFirstLaunchAt(): string {
    return this.firstLaunchAt;
  }

  getLastBackupAt(): string | null {
    return this.lastBackupAt;
  }

  getVaultId(): string {
    return this.vaultId;
  }

  getTodayDate(): string {
    return localDateString(this.now());
  }

  getTodayNoteId(): string {
    return dailyNoteId(this.vaultId, this.getTodayDate());
  }

  subscribeSyncStatus(fn: (snapshot: SyncStatusSnapshot) => void): () => void {
    this.syncSubscribers.add(fn);
    return () => {
      this.syncSubscribers.delete(fn);
    };
  }

  getSyncSnapshot(): SyncStatusSnapshot {
    return {
      status: this.syncStatus,
      lastSyncAt: this.lastSyncAt,
      error: this.syncError,
      syncConfig: this.syncConfig,
      e2eeEnabled: this.isE2eeEnabled(),
      e2eeUnlocked: this.isE2eeUnlocked(),
    };
  }

  getSyncConfig(): SyncConfig | null {
    return this.syncConfig;
  }

  isE2eeEnabled(): boolean {
    return this.syncEngine.isE2eeEnabled();
  }

  isE2eeUnlocked(): boolean {
    return this.syncEngine.isUnlocked();
  }

  async syncNow(): Promise<void> {
    await this.syncEngine.syncNow();
  }

  async bootstrapEdge(url: string, secret: string, deviceName: string): Promise<void> {
    const validatedUrl = validateEdgeUrl(url);
    const bootstrapClient = new HttpSyncAdapter({
      baseUrl: validatedUrl,
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
    });
    const { code } = await bootstrapClient.bootstrapCreate(secret, this.vaultId);
    const claimed = await bootstrapClient.claimPairCode(code, deviceName);

    await this.bridge.secureStore.set(EDGE_TOKEN_SECURE_KEY, claimed.token);
    await this.bridge.secureStore.set(EDGE_DEVICE_ID_SECURE_KEY, claimed.deviceId);

    const config: SyncConfig = {
      provider: 'edge',
      url: validatedUrl,
      deviceId: claimed.deviceId,
    };
    this.syncConfig = config;
    await this.store.kv.set(SYNC_NEEDS_FULL_ENQUEUE_KV_KEY, '1');
    await this.store.kv.set(SYNC_CONFIG_KV_KEY, JSON.stringify(config));

    const adapter = new HttpSyncAdapter({
      baseUrl: validatedUrl,
      getToken: () => this.bridge.secureStore.get(EDGE_TOKEN_SECURE_KEY),
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
    });
    this.edgeAdapter = adapter;
    this.supabaseAdapter = null;
    this.syncEngine.setAdapter(adapter);

    // Queued by the first push: see SYNC_NEEDS_FULL_ENQUEUE_KV_KEY.
    await this.syncNow();
  }

  async pairEdge(url: string, code: string, deviceName: string): Promise<{ e2eeEnabled: boolean }> {
    const validatedUrl = validateEdgeUrl(url);
    const pairClient = new HttpSyncAdapter({
      baseUrl: validatedUrl,
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
    });
    const claimed = await pairClient.claimPairCode(code.trim(), deviceName);

    await this.bridge.secureStore.set(EDGE_TOKEN_SECURE_KEY, claimed.token);
    await this.bridge.secureStore.set(EDGE_DEVICE_ID_SECURE_KEY, claimed.deviceId);

    const config: SyncConfig = {
      provider: 'edge',
      url: validatedUrl,
      deviceId: claimed.deviceId,
    };
    this.syncConfig = config;
    await this.store.kv.set(SYNC_NEEDS_FULL_ENQUEUE_KV_KEY, '1');
    await this.store.kv.set(SYNC_CONFIG_KV_KEY, JSON.stringify(config));

    const adapter = new HttpSyncAdapter({
      baseUrl: validatedUrl,
      getToken: () => this.bridge.secureStore.get(EDGE_TOKEN_SECURE_KEY),
      ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
    });
    this.edgeAdapter = adapter;
    this.supabaseAdapter = null;
    this.syncEngine.setSyncPaused(true);
    try {
      this.syncEngine.setAdapter(adapter);
      await this.adoptVaultId(claimed.vaultId);
    } finally {
      this.syncEngine.setSyncPaused(false);
    }
    if (!claimed.e2ee.enabled && this.syncEngine.isUnlocked()) {
      await this.syncNow();
    }
    await this.publishWidgetSafe();
    return { e2eeEnabled: claimed.e2ee.enabled };
  }

  async sendSupabaseOtp(url: string, anonKey: string, email: string): Promise<void> {
    const validatedUrl = validateEdgeUrl(url);
    const adapter = new SupabaseAdapter({
      url: validatedUrl,
      anonKey,
      storage: this.createSecureSupabaseStorage(),
    });
    await adapter.sendOtp(email);
  }

  async verifySupabaseOtp(
    url: string,
    anonKey: string,
    email: string,
    token: string,
  ): Promise<{ e2eeEnabled: boolean }> {
    const validatedUrl = validateEdgeUrl(url);
    const adapter = new SupabaseAdapter({
      url: validatedUrl,
      anonKey,
      storage: this.createSecureSupabaseStorage(),
    });
    await adapter.verifyOtp(email, token);
    const vault = await adapter.getVault();

    const config: SyncConfig = {
      provider: 'supabase',
      url: validatedUrl,
      anonKey,
    };
    this.syncConfig = config;
    await this.store.kv.set(SYNC_NEEDS_FULL_ENQUEUE_KV_KEY, '1');
    await this.store.kv.set(SYNC_CONFIG_KV_KEY, JSON.stringify(config));

    this.supabaseAdapter = adapter;
    this.edgeAdapter = null;
    this.syncEngine.setSyncPaused(true);
    try {
      this.syncEngine.setAdapter(adapter);
      await this.adoptVaultId(vault.vaultId);
    } finally {
      this.syncEngine.setSyncPaused(false);
    }
    if (!vault.e2ee.enabled && this.syncEngine.isUnlocked()) {
      await this.syncNow();
    }
    await this.publishWidgetSafe();
    return { e2eeEnabled: vault.e2ee.enabled };
  }

  async adoptVaultId(newVaultId: string): Promise<void> {
    const oldVaultId = this.vaultId;
    const docIds = [...this.knownDocIds];

    for (const id of docIds) {
      let doc = this.openDocs.get(id);
      let tempDoc: Y.Doc | null = null;

      if (!doc) {
        const updates = await this.store.loadUpdates(id);
        if (updates.length === 0) {
          continue;
        }
        tempDoc = new Y.Doc();
        for (const update of updates) {
          applyUpdate(tempDoc, update, 'load');
        }
        doc = tempDoc;
      }

      try {
        if (!doc.getMap('meta').has('kind')) {
          continue;
        }
        const docMeta = getDocMeta(doc);

        if (docMeta.seed) {
          const seedDef = SEED_NOTES.find((s) => s.id === id);
          const isUntouched =
            seedDef !== undefined &&
            getBody(doc) === seedDef.body &&
            docMeta.deletedAt === null &&
            !docMeta.pinned &&
            !docMeta.archived;

          if (isUntouched) {
            this.closeNote(id);
            await this.store.deleteDoc(id);
            this.knownDocIds.delete(id);
            delete this.metaIndex[id];
          }
          continue;
        }

        if (docMeta.kind === 'daily' && docMeta.dailyDate !== undefined) {
          const targetDailyId = dailyNoteId(newVaultId, docMeta.dailyDate);
          if (id !== targetDailyId) {
            const body = getBody(doc);
            const rolloverEntries = getRollover(doc);
            const isEmpty = body.trim().length === 0 && rolloverEntries.length === 0;

            if (!isEmpty) {
              const targetDoc = await this.ensureInitialized(targetDailyId, {
                kind: 'daily',
                dailyDate: docMeta.dailyDate,
                createdAt: docMeta.createdAt || this.now().toISOString(),
                origin: 'user',
              });
              targetDoc.transact(() => {
                const targetBody = targetDoc.getText('body');
                if (body.length > 0 && targetBody.toString().length === 0) {
                  targetBody.insert(0, body);
                }
                const targetRollover = targetDoc.getMap('rollover');
                for (const entry of rolloverEntries) {
                  if (!targetRollover.has(entry.sourceDate)) {
                    targetRollover.set(entry.sourceDate, entry.markdown);
                  }
                }
              }, 'user');
              this.refreshMetaIndex(targetDailyId, targetDoc);
            }

            if (oldVaultId !== newVaultId || isEmpty) {
              this.closeNote(id);
              await this.store.deleteDoc(id);
              this.knownDocIds.delete(id);
              delete this.metaIndex[id];
            }
          }
        }
      } finally {
        if (tempDoc) {
          tempDoc.destroy();
        }
      }
    }

    this.vaultId = newVaultId;
    await this.store.kv.set(VAULT_ID_KV_KEY, newVaultId);
    this.metaIndexDirty = true;
    await this.flush();

    await this.syncEngine.pull();

    const todayDate = this.getTodayDate();
    const todayId = dailyNoteId(newVaultId, todayDate);
    if (!this.knownDocIds.has(todayId)) {
      await this.ensureInitialized(todayId, {
        kind: 'daily',
        dailyDate: todayDate,
        createdAt: this.now().toISOString(),
        origin: 'init',
      });
    }

    this.metaIndexDirty = true;
    await this.flush();
    this.notifyIndexSubscribers();
  }

  async createEdgePairingCode(): Promise<{ code: string; vaultId: string; expiresAt: string }> {
    if (!this.edgeAdapter) {
      throw new Error('Edge sync is not configured');
    }
    return this.edgeAdapter.createPairCode();
  }

  async listEdgeDevices(): Promise<EdgeDeviceInfo[]> {
    if (!this.edgeAdapter) {
      throw new Error('Edge sync is not configured');
    }
    return this.edgeAdapter.listDevices();
  }

  async revokeEdgeDevice(deviceId: string): Promise<void> {
    if (!this.edgeAdapter) {
      throw new Error('Edge sync is not configured');
    }
    await this.edgeAdapter.revokeDevice(deviceId);
  }

  async enableE2ee(passphrase: string): Promise<string> {
    const recoveryJson = await this.syncEngine.enableE2ee(passphrase);
    this.notifySyncSubscribers();
    await this.publishWidgetSafe();
    return recoveryJson;
  }

  async unlockE2ee(passphrase: string): Promise<void> {
    await this.syncEngine.unlockE2ee(passphrase);
    this.notifySyncSubscribers();
    if (this.syncConfig && this.isOnline()) {
      await this.syncNow();
    }
    await this.publishWidgetSafe();
  }

  async unlockE2eeWithRecoveryFile(json: string): Promise<void> {
    await this.syncEngine.unlockE2eeWithRecoveryFile(json);
    this.notifySyncSubscribers();
    if (this.syncConfig && this.isOnline()) {
      await this.syncNow();
    }
    await this.publishWidgetSafe();
  }

  async disconnectSync(): Promise<void> {
    // Stop first: a running sync must not write its state back after it is cleared below.
    this.syncEngine.dispose();

    if (this.edgeAdapter && this.syncConfig?.provider === 'edge' && this.syncConfig.deviceId) {
      try {
        await this.edgeAdapter.revokeDevice(this.syncConfig.deviceId);
      } catch {
        // Best-effort remote revoke
      }
    } else if (this.supabaseAdapter && this.syncConfig?.provider === 'supabase') {
      try {
        await this.supabaseAdapter.signOut();
      } catch {
        // Best-effort remote sign-out
      }
    }

    await this.bridge.secureStore.del(EDGE_TOKEN_SECURE_KEY);
    await this.bridge.secureStore.del(EDGE_DEVICE_ID_SECURE_KEY);
    await this.bridge.secureStore.del(E2EE_KEY_SECURE_KEY);

    const rawSupaKeys = await this.store.kv.get(SUPABASE_KEYS_KV_KEY);
    if (rawSupaKeys) {
      try {
        const keys = JSON.parse(rawSupaKeys) as unknown;
        if (Array.isArray(keys)) {
          for (const key of keys) {
            if (typeof key === 'string' && key.length > 0) {
              await this.bridge.secureStore.del(key);
            }
          }
        }
      } catch {
        // Ignore malformed key list
      }
    }
    await this.store.kv.set(SUPABASE_KEYS_KV_KEY, '');
    await this.store.kv.set(SYNC_CONFIG_KV_KEY, '');
    await this.store.kv.set(SYNC_CURSOR_KV_KEY, '');
    await this.store.kv.set(SYNC_E2EE_META_KV_KEY, '');
    await this.store.kv.set(SYNC_E2EE_PENDING_KV_KEY, '');
    await this.store.kv.set(SYNC_OUTBOX_KV_KEY, '');
    await this.store.kv.set(SYNC_NOTE_COUNTS_KV_KEY, '');
    await this.store.kv.set(SYNC_NEEDS_FULL_ENQUEUE_KV_KEY, '');

    this.syncConfig = null;
    this.edgeAdapter = null;
    this.supabaseAdapter = null;
    this.syncStatus = 'disabled';
    this.syncError = null;
    this.syncEngine = this.createSyncEngine();
    this.notifySyncSubscribers();
    await this.publishWidgetSafe();
  }

  async flush(): Promise<void> {
    if (this.writeTimer !== null) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    await this.flushPendingMetadata();
  }

  getSaveError(): string | null {
    return this.saveError;
  }

  subscribeSaveError(fn: (message: string | null) => void): () => void {
    this.saveErrorSubscribers.add(fn);
    return () => {
      this.saveErrorSubscribers.delete(fn);
    };
  }

  private setSaveError(message: string | null): void {
    if (this.saveError === message) {
      return;
    }
    this.saveError = message;
    for (const fn of this.saveErrorSubscribers) {
      fn(message);
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.syncEngine.dispose();
    if (this.hydrationTimer !== null) {
      clearTimeout(this.hydrationTimer);
      this.hydrationTimer = null;
    }

    try {
      await this.flush();
    } catch {
      // Already reported through the save-error state
    }

    for (const unobserve of this.observedDocs.values()) {
      unobserve();
    }
    this.observedDocs.clear();

    for (const id of [...this.openDocs.keys()]) {
      this.repo.close(id);
    }
    this.openDocs.clear();
    this.indexSubscribers.clear();
    this.syncSubscribers.clear();
  }

  private async runRolloverWithDoc(
    todayDoc: Y.Doc,
    todayDate: string,
  ): Promise<{ status: 'rolled' | 'already' | 'no-source'; sourceDate?: string }> {
    let activeTempDoc: Y.Doc | null = null;

    const getDaily = async (date: string): Promise<Y.Doc | null> => {
      if (activeTempDoc !== null) {
        activeTempDoc.destroy();
        activeTempDoc = null;
      }

      const candidateId = dailyNoteId(this.vaultId, date);
      if (!this.knownDocIds.has(candidateId)) {
        return null;
      }

      const existingOpen = this.openDocs.get(candidateId);
      if (existingOpen) {
        return existingOpen;
      }

      const updates = await this.store.loadUpdates(candidateId);
      if (updates.length === 0) {
        return null;
      }

      const tempDoc = new Y.Doc();
      activeTempDoc = tempDoc;
      for (const update of updates) {
        applyUpdate(tempDoc, update, 'load');
      }
      return tempDoc;
    };

    try {
      const result = await rollover(todayDoc, todayDate, getDaily);
      if (result.status === 'rolled') {
        const todayId = dailyNoteId(this.vaultId, todayDate);
        this.refreshMetaIndex(todayId, todayDoc);
        this.metaIndexDirty = true;
      }
      return result;
    } finally {
      if (activeTempDoc !== null) {
        (activeTempDoc as Y.Doc).destroy();
      }
    }
  }

  private attachObservers(id: string, doc: Y.Doc): void {
    if (this.observedDocs.has(id)) {
      return;
    }

    const metaMap = doc.getMap('meta');
    const bodyText = doc.getText('body');
    const rolloverMap = doc.getMap('rollover');

    const onMeta = (_event: Y.YMapEvent<unknown>, _tr: Y.Transaction): void => {
      this.refreshMetaIndex(id, doc);
      this.metaIndexDirty = true;
      this.scheduleWrite();
      this.notifyIndexSubscribers();
    };

    const onContent = (
      _event: Y.YTextEvent | Y.YMapEvent<unknown>,
      tr: Y.Transaction,
    ): void => {
      const origin = tr.origin;
      if (typeof origin !== 'string' || !IGNORED_ORIGINS.has(origin)) {
        this.dirtyUpdatedAt.add(id);
      }
      this.refreshMetaIndex(id, doc);
      this.metaIndexDirty = true;
      this.scheduleWrite();
      this.notifyIndexSubscribers();
    };

    const onDocUpdate = (update: Uint8Array, origin: unknown): void => {
      if (typeof origin === 'string' && UNSENT_ORIGINS.has(origin)) {
        return;
      }
      void this.syncEngine.enqueueLocalUpdate(id, update).catch(() => {
        // The save-error banner already reports storage failures; pending updates
        // stay in SyncOutbox memory and are flushed on the next successful flush.
      });
    };

    metaMap.observe(onMeta);
    bodyText.observe(onContent);
    rolloverMap.observe(onContent);
    doc.on('update', onDocUpdate);

    this.observedDocs.set(id, () => {
      metaMap.unobserve(onMeta);
      bodyText.unobserve(onContent);
      rolloverMap.unobserve(onContent);
      doc.off('update', onDocUpdate);
    });
  }

  private refreshMetaIndex(id: string, doc: Y.Doc): void {
    if (doc.getMap('meta').has('kind')) {
      this.metaIndex[id] = deriveNoteMeta(doc, id);
      if (!this.dirtyIndexIds.has(id)) {
        this.dirtyIndexIds.add(id);
        void this.store.kv
          .set(META_INDEX_DIRTY_KV_KEY, [...this.dirtyIndexIds].join(','))
          .catch(() => {
            // Only affects how fresh the board is after a crash
          });
      }
    }
  }

  private scheduleWrite(): void {
    if (this.disposed) {
      return;
    }
    if (this.writeTimer !== null) {
      clearTimeout(this.writeTimer);
    }
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      void this.flushPendingMetadata().catch(() => {
        // Already reported through the save-error state
      });
    }, DEBOUNCE_WRITE_MS);
  }

  private async flushPendingMetadata(): Promise<void> {
    if (this.dirtyUpdatedAt.size > 0) {
      const ts = this.now().toISOString();
      const ids = [...this.dirtyUpdatedAt];
      this.dirtyUpdatedAt.clear();

      for (const id of ids) {
        const doc = this.openDocs.get(id);
        if (doc) {
          doc.transact(() => {
            setDocMeta(doc, { updatedAt: ts });
          }, 'meta-ts');
        }
      }
    }

    if (this.metaIndexDirty) {
      this.metaIndexDirty = false;
      this.dirtyIndexIds.clear();
      try {
        await this.store.kv.set(META_INDEX_KV_KEY, JSON.stringify(this.metaIndex));
        await this.store.kv.set(META_INDEX_DIRTY_KV_KEY, [...this.dirtyIndexIds].join(','));
      } catch {
        // The index is rebuilt from the notes; the notes themselves are checked below.
        this.metaIndexDirty = true;
      }
    }

    await this.repo.flush();
    await this.syncEngine.flushOutbox();
    await this.publishWidgetSafe();
  }

  private async publishWidgetSafe(): Promise<void> {
    if (this.disposed) {
      return;
    }
    try {
      const date = this.getTodayDate();
      if (this.isE2eeEnabled()) {
        await this.bridge.publishWidgetSnapshot({
          date,
          tasks: [],
          encrypted: true,
        });
        return;
      }

      const todayId = this.getTodayNoteId();
      const todayDoc = this.openDocs.get(todayId);
      if (!todayDoc || !todayDoc.getMap('meta').has('kind')) {
        await this.bridge.publishWidgetSnapshot({ date, tasks: [] });
        return;
      }

      const docMeta = getDocMeta(todayDoc);
      if (docMeta.deletedAt !== null) {
        await this.bridge.publishWidgetSnapshot({ date, tasks: [] });
        return;
      }

      const tasks: Array<{ text: string; done: boolean }> = [];
      for (const entry of getRollover(todayDoc)) {
        for (const task of extractTasks(entry.markdown)) {
          tasks.push({ text: task.text, done: task.checked });
        }
      }
      for (const task of extractTasks(getBody(todayDoc))) {
        tasks.push({ text: task.text, done: task.checked });
      }

      await this.bridge.publishWidgetSnapshot({ date, tasks });
    } catch {
      // Widget snapshot publishing is non-fatal
    }
  }

  private scheduleIdleHydration(): void {
    const missing = [...this.knownDocIds].filter((id) => this.metaIndex[id] === undefined);
    if (missing.length === 0 || this.disposed) {
      return;
    }

    let cursor = 0;

    const runBatch = async (): Promise<void> => {
      this.hydrationTimer = null;
      if (this.disposed) {
        return;
      }

      const end = Math.min(cursor + HYDRATION_BATCH_SIZE, missing.length);
      let hydratedAny = false;

      for (; cursor < end; cursor++) {
        if (this.disposed) {
          return;
        }
        const id = missing[cursor];
        if (id === undefined || this.metaIndex[id] !== undefined) {
          continue;
        }

        const openDoc = this.openDocs.get(id);
        if (openDoc) {
          if (openDoc.getMap('meta').has('kind')) {
            this.metaIndex[id] = deriveNoteMeta(openDoc, id);
            hydratedAny = true;
          }
          continue;
        }

        const tempDoc = new Y.Doc();
        try {
          const updates = await this.store.loadUpdates(id);
          for (const update of updates) {
            applyUpdate(tempDoc, update, 'load');
          }
          if (tempDoc.getMap('meta').has('kind')) {
            this.metaIndex[id] = deriveNoteMeta(tempDoc, id);
            hydratedAny = true;
          }
        } catch {
          // One unreadable note must not hide the others
        } finally {
          tempDoc.destroy();
        }
      }

      if (hydratedAny) {
        this.metaIndexDirty = true;
        this.notifyIndexSubscribers();
      }

      if (cursor < missing.length && !this.disposed) {
        this.hydrationTimer = setTimeout(() => {
          void runBatch();
        }, 0);
      } else if (this.metaIndexDirty && !this.disposed) {
        try {
          await this.flushPendingMetadata();
        } catch {
          // Already reported through the save-error state
        }
      }
    };

    this.hydrationTimer = setTimeout(() => {
      void runBatch();
    }, 0);
  }

  private notifyIndexSubscribers(): void {
    const snapshot = this.getIndex();
    for (const fn of this.indexSubscribers) {
      fn(snapshot);
    }
  }

  private notifySyncSubscribers(): void {
    const snapshot = this.getSyncSnapshot();
    for (const fn of this.syncSubscribers) {
      fn(snapshot);
    }
  }

  private isOnline(): boolean {
    return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  }

  private createSecureSupabaseStorage(): SupabaseAuthStorage {
    const recordKey = async (key: string): Promise<void> => {
      const raw = await this.store.kv.get(SUPABASE_KEYS_KV_KEY);
      const keys = new Set<string>();
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as unknown;
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (typeof item === 'string') {
                keys.add(item);
              }
            }
          }
        } catch {
          // Ignore malformed key list
        }
      }
      if (!keys.has(key)) {
        keys.add(key);
        await this.store.kv.set(SUPABASE_KEYS_KV_KEY, JSON.stringify([...keys]));
      }
    };

    return {
      getItem: (key) => this.bridge.secureStore.get(key),
      setItem: async (key, value) => {
        await recordKey(key);
        await this.bridge.secureStore.set(key, value);
      },
      removeItem: (key) => this.bridge.secureStore.del(key),
    };
  }

  private async restoreSyncAdapter(rawConfig: string): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawConfig);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') {
      return;
    }

    const candidate = parsed as Partial<SyncConfig>;
    if (candidate.provider === 'edge' && typeof candidate.url === 'string') {
      const validatedUrl = validateEdgeUrl(candidate.url);
      this.syncConfig = {
        provider: 'edge',
        url: validatedUrl,
        ...(typeof candidate.deviceId === 'string' ? { deviceId: candidate.deviceId } : {}),
      };
      const adapter = new HttpSyncAdapter({
        baseUrl: validatedUrl,
        getToken: () => this.bridge.secureStore.get(EDGE_TOKEN_SECURE_KEY),
        ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
      });
      this.edgeAdapter = adapter;
      this.supabaseAdapter = null;
      this.syncEngine.setAdapter(adapter);
      return;
    }

    if (
      candidate.provider === 'supabase' &&
      typeof candidate.url === 'string' &&
      typeof candidate.anonKey === 'string'
    ) {
      const validatedUrl = validateEdgeUrl(candidate.url);
      this.syncConfig = {
        provider: 'supabase',
        url: validatedUrl,
        anonKey: candidate.anonKey,
      };
      const adapter = new SupabaseAdapter({
        url: validatedUrl,
        anonKey: candidate.anonKey,
        storage: this.createSecureSupabaseStorage(),
      });
      this.supabaseAdapter = adapter;
      this.edgeAdapter = null;
      this.syncEngine.setAdapter(adapter);
    }
  }

  private async applyRemoteUpdate(noteId: string, bytes: Uint8Array): Promise<void> {
    if (this.disposed) {
      throw new Error('Vault is closed');
    }
    const openDoc = this.openDocs.get(noteId);
    if (openDoc) {
      Y.applyUpdate(openDoc, bytes, 'remote');
      return;
    }

    await this.store.appendUpdate(noteId, bytes);
    this.knownDocIds.add(noteId);

    const updates = await this.store.loadUpdates(noteId);
    const tempDoc = new Y.Doc();
    try {
      for (const update of updates) {
        applyUpdate(tempDoc, update, 'load');
      }
      this.refreshMetaIndex(noteId, tempDoc);
    } finally {
      tempDoc.destroy();
    }

    this.metaIndexDirty = true;
    this.scheduleWrite();
    this.notifyIndexSubscribers();
  }

  private async loadDocSnapshot(noteId: string): Promise<Uint8Array | null> {
    const openDoc = this.openDocs.get(noteId);
    if (openDoc) {
      return encodeDoc(openDoc);
    }

    const updates = await this.store.loadUpdates(noteId);
    if (updates.length === 0) {
      return null;
    }

    const tempDoc = new Y.Doc();
    try {
      for (const update of updates) {
        applyUpdate(tempDoc, update, 'load');
      }
      return encodeDoc(tempDoc);
    } finally {
      tempDoc.destroy();
    }
  }

  private async getRegistryEntry(
    noteId: string,
    encrypted: boolean,
  ): Promise<NoteRegistryEntry | null> {
    let meta = this.metaIndex[noteId];
    if (!meta) {
      const openDoc = this.openDocs.get(noteId);
      if (openDoc && openDoc.getMap('meta').has('kind')) {
        meta = deriveNoteMeta(openDoc, noteId);
        this.metaIndex[noteId] = meta;
      } else {
        const updates = await this.store.loadUpdates(noteId);
        if (updates.length > 0) {
          const tempDoc = new Y.Doc();
          try {
            for (const update of updates) {
              applyUpdate(tempDoc, update, 'load');
            }
            if (tempDoc.getMap('meta').has('kind')) {
              meta = deriveNoteMeta(tempDoc, noteId);
              this.metaIndex[noteId] = meta;
            }
          } finally {
            tempDoc.destroy();
          }
        }
      }
    }

    if (!meta) {
      return null;
    }

    return {
      id: meta.id,
      kind: meta.kind,
      ...(meta.dailyDate !== undefined ? { dailyDate: meta.dailyDate } : {}),
      deletedAt: meta.deletedAt,
      ...(encrypted
        ? {}
        : {
            plainIndex: {
              title: meta.title,
              tags: meta.tags,
              pinned: meta.pinned,
              archived: meta.archived,
            },
          }),
    };
  }
}
