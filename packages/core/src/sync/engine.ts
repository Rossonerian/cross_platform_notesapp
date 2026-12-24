import {
  PBKDF2_ITERATIONS,
  decrypt,
  deriveKey,
  encrypt,
  exportRecoveryFile,
  generateSalt,
  importRecoveryFile,
  makeKeyCheck,
  verifyKeyCheck,
} from '../crypto';
import { newId } from '../ids';
import type { DocStore } from '../store/docstore';
import type { NoteRegistryEntry, SyncAdapter, SyncDelta } from '../types';
import type { E2eeMeta, SyncStatus, VaultMetaAdapter } from './adapter';
import { base64ToBytes, bytesToBase64, deltaBytes, makeDelta } from './codec';
import { chunkPushBatches } from './http';
import { SyncOutbox } from './queue';

const CURSOR_KV_KEY = 'sync:cursor';
const E2EE_META_KV_KEY = 'sync:e2ee:meta';
const NOTE_COUNTS_KV_KEY = 'sync:note-update-counts';
const CLIENT_ID_KV_KEY = 'sync:client-id';
const NEEDS_FULL_ENQUEUE_KV_KEY = 'sync:needsFullEnqueue';

const MAX_PBKDF2_ITERATIONS = 5_000_000;
const MIN_SALT_BYTES = 16;
const DEFAULT_DEBOUNCE_MS = 1500;
const DEFAULT_COMPACT_THRESHOLD = 100;

export function validateKdfParams(salt: Uint8Array, iterations: number): void {
  if (
    !Number.isInteger(iterations) ||
    iterations < PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    throw new Error(
      `Invalid KDF iterations (${iterations}): must be an integer between ${PBKDF2_ITERATIONS} and ${MAX_PBKDF2_ITERATIONS}`,
    );
  }
  if (salt.length < MIN_SALT_BYTES) {
    throw new Error(
      `Invalid KDF salt length (${salt.length}): must be at least ${MIN_SALT_BYTES} bytes`,
    );
  }
}

export interface SyncEngineOptions {
  store: DocStore;
  adapter: SyncAdapter;
  clientId?: string;
  debounceMs?: number;
  compactThreshold?: number;
  isOnline?: () => boolean;
  applyRemoteUpdate: (noteId: string, bytes: Uint8Array) => Promise<void> | void;
  loadDocSnapshot: (noteId: string) => Promise<Uint8Array | null>;
  getRegistryEntry: (
    noteId: string,
    encrypted: boolean,
  ) => Promise<NoteRegistryEntry | null>;
  listKnownDocIds: () => Promise<string[]>;
  onStatusChange?: (status: SyncStatus, error?: string | null) => void;
  onSyncSuccess?: (lastSyncAt: string) => void;
}

function hasVaultMetaAdapter(adapter: SyncAdapter): adapter is SyncAdapter & VaultMetaAdapter {
  return (
    'getVault' in adapter &&
    typeof (adapter as Partial<VaultMetaAdapter>).getVault === 'function' &&
    'setVaultE2ee' in adapter &&
    typeof (adapter as Partial<VaultMetaAdapter>).setVaultE2ee === 'function'
  );
}

/**
 * Pure-TS sync orchestrator managing pull, push, durable outbox,
 * compaction, and E2EE key lifecycle.
 */
export class SyncEngine {
  private readonly store: DocStore;
  private adapter: SyncAdapter;
  private readonly outbox: SyncOutbox;
  private readonly debounceMs: number;
  private readonly compactThreshold: number;
  private readonly isOnline: () => boolean;
  private readonly applyRemoteUpdate: (
    noteId: string,
    bytes: Uint8Array,
  ) => Promise<void> | void;
  private readonly loadDocSnapshot: (noteId: string) => Promise<Uint8Array | null>;
  private readonly getRegistryEntry: (
    noteId: string,
    encrypted: boolean,
  ) => Promise<NoteRegistryEntry | null>;
  private readonly listKnownDocIds: () => Promise<string[]>;
  private readonly onStatusChange?: (status: SyncStatus, error?: string | null) => void;
  private readonly onSyncSuccess?: (lastSyncAt: string) => void;

  private clientId: string | null;
  private status: SyncStatus;
  private e2eeKey: CryptoKey | null = null;
  private e2eeEnabled = false;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private syncInFlight: Promise<void> | null = null;
  private syncPaused = false;

  constructor(opts: SyncEngineOptions) {
    this.store = opts.store;
    this.adapter = opts.adapter;
    this.outbox = new SyncOutbox(opts.store);
    this.clientId = opts.clientId ?? null;
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.compactThreshold = opts.compactThreshold ?? DEFAULT_COMPACT_THRESHOLD;
    this.isOnline = opts.isOnline ?? (() => true);
    this.applyRemoteUpdate = opts.applyRemoteUpdate;
    this.loadDocSnapshot = opts.loadDocSnapshot;
    this.getRegistryEntry = opts.getRegistryEntry;
    this.listKnownDocIds = opts.listKnownDocIds;
    this.onStatusChange = opts.onStatusChange;
    this.onSyncSuccess = opts.onSyncSuccess;
    this.status = opts.adapter.name === 'local' ? 'disabled' : 'idle';
  }

  getStatus(): SyncStatus {
    return this.status;
  }

  isE2eeEnabled(): boolean {
    return this.e2eeEnabled;
  }

  isUnlocked(): boolean {
    return !this.e2eeEnabled || this.e2eeKey !== null;
  }

  setAdapter(adapter: SyncAdapter): void {
    this.adapter = adapter;
    if (adapter.name === 'local') {
      this.clearDebounce();
      this.setStatus('disabled');
    } else if (this.status === 'disabled') {
      this.setStatus('idle');
    }
  }

  setE2eeKey(key: CryptoKey | null, enabled?: boolean): void {
    this.e2eeKey = key;
    if (enabled !== undefined) {
      this.e2eeEnabled = enabled;
    }
    if (this.e2eeEnabled && !this.e2eeKey) {
      this.setStatus('locked');
    } else if (this.status === 'locked' && this.e2eeKey) {
      this.setStatus(this.adapter.name === 'local' ? 'disabled' : 'idle');
    }
  }

  setSyncPaused(paused: boolean): void {
    this.syncPaused = paused;
    if (paused) {
      this.clearDebounce();
    }
  }

  flushOutbox(): Promise<void> {
    return this.outbox.flushPending();
  }

  dispose(): void {
    this.clearDebounce();
  }

  async getCursor(): Promise<number> {
    const raw = await this.store.kv.get(CURSOR_KV_KEY);
    if (!raw) {
      return 0;
    }
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }

  async enqueueLocalUpdate(noteId: string, update: Uint8Array): Promise<void> {
    if (this.adapter.name === 'local' || this.syncPaused) {
      return;
    }
    await this.outbox.enqueue(noteId, update);
    if (this.isOnline() && (!this.e2eeEnabled || this.e2eeKey !== null)) {
      this.scheduleSync();
    }
  }

  async enqueueFullVault(): Promise<void> {
    const docIds = await this.listKnownDocIds();
    for (const docId of docIds) {
      const snap = await this.loadDocSnapshot(docId);
      if (snap && snap.length > 0) {
        await this.outbox.enqueue(docId, snap);
      }
    }
  }

  async syncNow(): Promise<void> {
    this.clearDebounce();
    if (this.syncInFlight) {
      return this.syncInFlight;
    }

    const run = this.runSyncCycle().finally(() => {
      if (this.syncInFlight === run) {
        this.syncInFlight = null;
      }
    });
    this.syncInFlight = run;
    return run;
  }

  async pull(): Promise<void> {
    if (this.adapter.name === 'local') {
      this.setStatus('disabled');
      return;
    }

    await this.hydrateE2eeState();

    if (hasVaultMetaAdapter(this.adapter)) {
      const vault = await this.adapter.getVault();
      if (vault.e2ee.enabled) {
        this.e2eeEnabled = true;
        await this.saveE2eeMeta(vault.e2ee);
        if (!this.e2eeKey) {
          this.setStatus('locked');
          return;
        }
      }
    }

    const cursor = await this.getCursor();
    const res = await this.adapter.pull(cursor);
    const counts = await this.readNoteCounts();

    for (const delta of res.updates) {
      if (this.e2eeEnabled && !delta.encrypted) {
        throw new Error('Rejected unencrypted update while E2EE is enabled');
      }

      let bytes = deltaBytes(delta);
      if (delta.encrypted) {
        if (!this.e2eeKey) {
          this.e2eeEnabled = true;
          this.setStatus('locked');
          return;
        }
        bytes = await decrypt(this.e2eeKey, bytes);
      }

      await this.applyRemoteUpdate(delta.noteId, bytes);
      counts[delta.noteId] = (counts[delta.noteId] ?? 0) + 1;
    }

    await this.writeNoteCounts(counts);

    const latestSeq = Number(res.latestSeq);
    if (Number.isFinite(latestSeq) && latestSeq > cursor) {
      await this.store.kv.set(CURSOR_KV_KEY, String(latestSeq));
    }
  }

  async push(): Promise<void> {
    if (this.adapter.name === 'local') {
      return;
    }

    await this.hydrateE2eeState();

    if ((this.e2eeEnabled || this.status === 'locked') && !this.e2eeKey) {
      this.setStatus('locked');
      throw new Error('Cannot push while vault is locked without an unlocked E2EE key');
    }

    await this.ensureFullEnqueueIfNeeded();
    const batch = await this.outbox.peekCollapsed();
    if (batch.length === 0) {
      return;
    }

    const counts = await this.readNoteCounts();
    const needsCompaction = new Set<string>();
    for (const item of batch) {
      if ((counts[item.noteId] ?? 0) > this.compactThreshold) {
        needsCompaction.add(item.noteId);
      }
    }

    if (needsCompaction.size > 0) {
      await this.pull();
      // The pull can discover that another device turned encryption on.
      if (this.e2eeEnabled && !this.e2eeKey) {
        throw new Error('Vault is locked: unlock encryption before syncing');
      }
    }

    const compactUpToSeq = await this.getCursor();
    const clientId = await this.getOrCreateClientId();
    const deltas: SyncDelta[] = [];
    const registryMap = new Map<string, NoteRegistryEntry>();
    const deltaNoteMap = new Map<string, { noteId: string; count: number; compacted: boolean }>();

    for (const item of batch) {
      const compacting = needsCompaction.has(item.noteId);
      let plainBytes = item.update;
      if (compacting) {
        const snap = await this.loadDocSnapshot(item.noteId);
        if (snap && snap.length > 0) {
          plainBytes = snap;
        }
      }

      const payloadBytes =
        this.e2eeEnabled && this.e2eeKey
          ? await encrypt(this.e2eeKey, plainBytes)
          : plainBytes;

      const delta = makeDelta({
        noteId: item.noteId,
        clientId,
        update: payloadBytes,
        encrypted: this.e2eeEnabled,
      });

      if (compacting) {
        delta.isSnapshot = true;
        delta.compactUpToSeq = compactUpToSeq;
      }

      deltas.push(delta);
      deltaNoteMap.set(delta.clientUpdateId, {
        noteId: item.noteId,
        count: item.count,
        compacted: compacting,
      });

      if (!registryMap.has(item.noteId)) {
        const entry = await this.getRegistryEntry(item.noteId, this.e2eeEnabled);
        if (entry) {
          registryMap.set(item.noteId, entry);
        }
      }
    }

    const batches = chunkPushBatches(deltas, [...registryMap.values()]);
    for (const pushBatch of batches) {
      const pushRes = await this.adapter.push(pushBatch.updates, pushBatch.registry);

      const ackedCounts = new Map<string, number>();
      for (const ackId of pushRes.ackIds) {
        const info = deltaNoteMap.get(ackId);
        if (!info) {
          continue;
        }
        ackedCounts.set(info.noteId, info.count);
        if (info.compacted) {
          counts[info.noteId] = 1;
        } else {
          counts[info.noteId] = (counts[info.noteId] ?? 0) + 1;
        }
      }

      await this.outbox.ackCounts(ackedCounts);
      await this.writeNoteCounts(counts);
    }
  }

  async enableE2ee(passphrase: string): Promise<string> {
    if (!passphrase) {
      throw new Error('Passphrase is required to enable E2EE');
    }

    const salt = generateSalt();
    const iterations = PBKDF2_ITERATIONS;
    validateKdfParams(salt, iterations);

    const key = await deriveKey(passphrase, salt, iterations);
    const keyCheck = await makeKeyCheck(key);

    if (this.adapter.name !== 'local') {
      await this.pull();
    }

    this.e2eeKey = key;
    this.e2eeEnabled = true;

    const meta: E2eeMeta = {
      enabled: true,
      kdfSalt: bytesToBase64(salt),
      kdfIterations: iterations,
      keyCheck,
    };

    await this.saveE2eeMeta(meta);
    if (hasVaultMetaAdapter(this.adapter)) {
      await this.adapter.setVaultE2ee(meta);
    }

    if (this.adapter.name !== 'local') {
      await this.ensureFullEnqueueIfNeeded();
      const compactUpToSeq = await this.getCursor();
      const clientId = await this.getOrCreateClientId();
      const docIds = await this.listKnownDocIds();
      const deltas: SyncDelta[] = [];
      const registry: NoteRegistryEntry[] = [];
      const counts = await this.readNoteCounts();
      // Read before the snapshots, so edits made while pushing stay queued.
      const queued = new Map(
        (await this.outbox.peekCollapsed()).map((item) => [item.noteId, item.count]),
      );
      const acked = new Map<string, number>();

      for (const docId of docIds) {
        const snap = await this.loadDocSnapshot(docId);
        if (!snap || snap.length === 0) {
          continue;
        }
        const encrypted = await encrypt(key, snap);
        const delta = makeDelta({
          noteId: docId,
          clientId,
          update: encrypted,
          encrypted: true,
        });
        delta.isSnapshot = true;
        delta.compactUpToSeq = compactUpToSeq;
        deltas.push(delta);

        const entry = await this.getRegistryEntry(docId, true);
        if (entry) {
          registry.push(entry);
        }
      }

      const batches = chunkPushBatches(deltas, registry);
      for (const pushBatch of batches) {
        const res = await this.adapter.push(pushBatch.updates, pushBatch.registry);
        const ackSet = new Set(res.ackIds);
        for (const d of pushBatch.updates) {
          if (ackSet.has(d.clientUpdateId)) {
            counts[d.noteId] = 1;
            acked.set(d.noteId, queued.get(d.noteId) ?? 0);
          }
        }
        await this.writeNoteCounts(counts);
      }
      await this.outbox.ackCounts(acked);
    }

    this.setStatus(this.adapter.name === 'local' ? 'disabled' : 'idle');
    return exportRecoveryFile(key, salt, iterations);
  }

  async unlockE2ee(passphrase: string): Promise<void> {
    const meta = await this.resolveE2eeMeta();
    if (!meta || !meta.enabled || !meta.kdfSalt || meta.kdfIterations === null) {
      throw new Error('E2EE is not enabled for this vault');
    }

    const salt = base64ToBytes(meta.kdfSalt);
    validateKdfParams(salt, meta.kdfIterations);

    const key = await deriveKey(passphrase, salt, meta.kdfIterations);
    if (meta.keyCheck) {
      const ok = await verifyKeyCheck(key, meta.keyCheck);
      if (!ok) {
        throw new Error('Incorrect E2EE passphrase');
      }
    }

    this.e2eeKey = key;
    this.e2eeEnabled = true;
    this.setStatus(this.adapter.name === 'local' ? 'disabled' : 'idle');
  }

  async unlockE2eeWithRecoveryFile(json: string): Promise<void> {
    const { key, salt, iterations } = await importRecoveryFile(json);
    validateKdfParams(salt, iterations);

    const meta = await this.resolveE2eeMeta();
    if (meta?.keyCheck) {
      const ok = await verifyKeyCheck(key, meta.keyCheck);
      if (!ok) {
        throw new Error('Recovery file does not match this vault');
      }
    }

    this.e2eeKey = key;
    this.e2eeEnabled = true;
    this.setStatus(this.adapter.name === 'local' ? 'disabled' : 'idle');
  }

  private async runSyncCycle(): Promise<void> {
    if (this.adapter.name === 'local') {
      this.setStatus('disabled');
      return;
    }

    if (this.syncPaused) {
      return;
    }

    if (!this.isOnline()) {
      this.setStatus('offline');
      return;
    }

    this.setStatus('syncing');
    try {
      await this.pull();
      if (this.status === 'locked' || (this.e2eeEnabled && !this.e2eeKey)) {
        this.setStatus('locked');
        return;
      }
      await this.push();
      this.setStatus('synced');
      this.onSyncSuccess?.(new Date().toISOString());
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sync failed';
      this.setStatus('error', message);
      throw err;
    }
  }

  private scheduleSync(): void {
    if (this.syncPaused) {
      return;
    }
    this.clearDebounce();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncNow().catch(() => {
        // Status is already updated to 'error' inside runSyncCycle
      });
    }, this.debounceMs);
  }

  private clearDebounce(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private setStatus(status: SyncStatus, error: string | null = null): void {
    this.status = status;
    this.onStatusChange?.(status, error);
  }

  private async ensureFullEnqueueIfNeeded(): Promise<void> {
    const flag = await this.store.kv.get(NEEDS_FULL_ENQUEUE_KV_KEY);
    if (flag !== '1') {
      return;
    }
    await this.enqueueFullVault();
    await this.store.kv.set(NEEDS_FULL_ENQUEUE_KV_KEY, '');
  }

  private async hydrateE2eeState(): Promise<void> {
    if (this.e2eeEnabled) {
      return;
    }
    const cached = await this.readE2eeMeta();
    if (cached?.enabled) {
      this.e2eeEnabled = true;
    }
  }

  private async resolveE2eeMeta(): Promise<E2eeMeta | null> {
    if (hasVaultMetaAdapter(this.adapter)) {
      const vault = await this.adapter.getVault();
      if (vault.e2ee.enabled) {
        await this.saveE2eeMeta(vault.e2ee);
        return vault.e2ee;
      }
    }
    return this.readE2eeMeta();
  }

  private async readE2eeMeta(): Promise<E2eeMeta | null> {
    const raw = await this.store.kv.get(E2EE_META_KV_KEY);
    if (!raw) {
      return null;
    }
    try {
      return JSON.parse(raw) as E2eeMeta;
    } catch {
      return null;
    }
  }

  private async saveE2eeMeta(meta: E2eeMeta): Promise<void> {
    await this.store.kv.set(E2EE_META_KV_KEY, JSON.stringify(meta));
  }

  private async readNoteCounts(): Promise<Record<string, number>> {
    const raw = await this.store.kv.get(NOTE_COUNTS_KV_KEY);
    if (!raw) {
      return {};
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
      }
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          out[k] = v;
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private async writeNoteCounts(counts: Record<string, number>): Promise<void> {
    await this.store.kv.set(NOTE_COUNTS_KV_KEY, JSON.stringify(counts));
  }

  private async getOrCreateClientId(): Promise<string> {
    if (this.clientId) {
      return this.clientId;
    }
    const existing = await this.store.kv.get(CLIENT_ID_KV_KEY);
    if (existing) {
      this.clientId = existing;
      return existing;
    }
    const created = newId();
    this.clientId = created;
    await this.store.kv.set(CLIENT_ID_KV_KEY, created);
    return created;
  }
}
