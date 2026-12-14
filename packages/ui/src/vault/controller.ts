import {
  DocRepo,
  applyUpdate,
  dailyNoteId,
  deriveNoteMeta,
  drainCapturesInto,
  encodeDoc,
  exportVault,
  getBody,
  getDocMeta,
  getRollover,
  importVault,
  localDateString,
  newId,
  requestPersistentStorage,
  rollover,
  setDocMeta,
  toggleCarriedTask,
  type DocStore,
  type NoteKind,
  type NoteMeta,
  type VaultFile,
} from '@pebble/core';
import * as Y from 'yjs';
import type { PlatformBridge } from '../platform/bridge';
import { SEED_NOTES } from './seed';

const META_INDEX_KV_KEY = 'metaIndex:v1';
const VAULT_ID_KV_KEY = 'vaultId';
const FIRST_LAUNCH_KV_KEY = 'firstLaunchAt';
const LAST_BACKUP_KV_KEY = 'lastBackupAt';
const SEEDED_ONCE_KV_KEY = 'seededOnce';
const SYNC_CONFIG_KV_KEY = 'syncConfig';

const IGNORED_ORIGINS = new Set(['load', 'init', 'import', 'seed', 'remote', 'meta-ts']);
const DEBOUNCE_WRITE_MS = 500;
const HYDRATION_BATCH_SIZE = 50;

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
  private readonly repo: DocRepo;

  private readonly openDocs = new Map<string, Y.Doc>();
  private readonly observedDocs = new Map<string, () => void>();
  private readonly dirtyUpdatedAt = new Set<string>();
  private readonly indexSubscribers = new Set<(index: Record<string, NoteMeta>) => void>();

  private knownDocIds = new Set<string>();
  private metaIndex: Record<string, NoteMeta> = {};
  private metaIndexDirty = false;
  private vaultId = '';
  private firstLaunchAt = '';
  private lastBackupAt: string | null = null;

  private writeTimer: ReturnType<typeof setTimeout> | null = null;
  private hydrationTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(store: DocStore, bridge: PlatformBridge, now?: () => Date) {
    this.store = store;
    this.bridge = bridge;
    this.now = now ?? (() => new Date());
    this.repo = new DocRepo(store);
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

    this.lastBackupAt = await this.store.kv.get(LAST_BACKUP_KV_KEY);

    // 3. Seed demo notes only on fresh empty vault before first seed
    const seededOnce = await this.store.kv.get(SEEDED_ONCE_KV_KEY);
    const syncConfig = await this.store.kv.get(SYNC_CONFIG_KV_KEY);
    if (this.knownDocIds.size === 0 && seededOnce !== 'true' && !syncConfig) {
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
    const captures = await this.bridge.drainCaptureInbox();
    if (captures.length > 0) {
      drainCapturesInto(todayDoc, captures);
      this.refreshMetaIndex(todayId, todayDoc);
      this.metaIndexDirty = true;
    }

    await this.flush();
    this.notifyIndexSubscribers();

    // 6. Hydrate any knownDocIds missing from metaIndex in idle 50-doc batches
    this.scheduleIdleHydration();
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
      if (meta.deletedAt === null && meta.title.trim().toLowerCase() === normalized) {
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

      const updates = await this.store.loadUpdates(id);
      let isActiveSeed = false;
      const tempDoc = new Y.Doc();
      try {
        for (const update of updates) {
          applyUpdate(tempDoc, update, 'load');
        }
        if (tempDoc.getMap('meta').has('kind')) {
          const meta = getDocMeta(tempDoc);
          isActiveSeed = meta.seed && meta.deletedAt === null;
        }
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
    return result;
  }

  async exportBackupZip(): Promise<{ count: number; exportedAt: string }> {
    await this.flush();

    const docIds = await this.store.listDocIds();
    const tempDocs: Y.Doc[] = [];
    const docs: Array<{ id: string; doc: Y.Doc }> = [];

    try {
      for (const id of docIds) {
        const existingOpen = this.openDocs.get(id);
        if (existingOpen) {
          docs.push({ id, doc: existingOpen });
          continue;
        }

        const updates = await this.store.loadUpdates(id);
        const tempDoc = new Y.Doc();
        tempDocs.push(tempDoc);
        for (const update of updates) {
          applyUpdate(tempDoc, update, 'load');
        }
        docs.push({ id, doc: tempDoc });
      }

      const files = exportVault(docs);
      const suggestedName = `pebble-backup-${localDateString(this.now())}.zip`;
      await this.bridge.saveExport(files, suggestedName);

      const exportedAt = this.now().toISOString();
      await this.store.kv.set(LAST_BACKUP_KV_KEY, exportedAt);
      this.lastBackupAt = exportedAt;

      return { count: files.length, exportedAt };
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
            const incomingBody = getBody(importedDoc);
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

  async flush(): Promise<void> {
    if (this.writeTimer !== null) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    await this.flushPendingMetadata();
    await this.repo.flush();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.hydrationTimer !== null) {
      clearTimeout(this.hydrationTimer);
      this.hydrationTimer = null;
    }

    await this.flush();

    for (const unobserve of this.observedDocs.values()) {
      unobserve();
    }
    this.observedDocs.clear();

    for (const id of [...this.openDocs.keys()]) {
      this.repo.close(id);
    }
    this.openDocs.clear();
    this.indexSubscribers.clear();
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

    metaMap.observe(onMeta);
    bodyText.observe(onContent);
    rolloverMap.observe(onContent);

    this.observedDocs.set(id, () => {
      metaMap.unobserve(onMeta);
      bodyText.unobserve(onContent);
      rolloverMap.unobserve(onContent);
    });
  }

  private refreshMetaIndex(id: string, doc: Y.Doc): void {
    if (doc.getMap('meta').has('kind')) {
      this.metaIndex[id] = deriveNoteMeta(doc, id);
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
      void this.flushPendingMetadata();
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
      await this.store.kv.set(META_INDEX_KV_KEY, JSON.stringify(this.metaIndex));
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

        const updates = await this.store.loadUpdates(id);
        const tempDoc = new Y.Doc();
        try {
          for (const update of updates) {
            applyUpdate(tempDoc, update, 'load');
          }
          if (tempDoc.getMap('meta').has('kind')) {
            this.metaIndex[id] = deriveNoteMeta(tempDoc, id);
            hydratedAny = true;
          }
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
        this.metaIndexDirty = false;
        await this.store.kv.set(META_INDEX_KV_KEY, JSON.stringify(this.metaIndex));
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
}
