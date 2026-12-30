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
import { HttpSyncError, chunkPushBatches, type PushBatch } from './http';
import { NEEDS_FULL_ENQUEUE_KV_KEY, SyncOutbox } from './queue';

const CURSOR_KV_KEY = 'sync:cursor';
const E2EE_META_KV_KEY = 'sync:e2ee:meta';
const E2EE_PENDING_KV_KEY = 'sync:e2ee:pending';
const NOTE_COUNTS_KV_KEY = 'sync:note-update-counts';
const CLIENT_ID_KV_KEY = 'sync:client-id';

const MAX_PBKDF2_ITERATIONS = 5_000_000;
const MIN_SALT_BYTES = 16;
const DEFAULT_DEBOUNCE_MS = 1500;
const DEFAULT_COMPACT_THRESHOLD = 100;
const DEFAULT_RETRY_BASE_MS = 5_000;
const DEFAULT_RETRY_MAX_MS = 300_000;

const ALREADY_ENCRYPTED_ERROR =
  'Encryption is already on for this vault. Unlock it with its passphrase instead.';
const MISSING_KEY_CHECK_ERROR =
  'The sync server sent incomplete encryption settings, so the key cannot be checked.';
const UNENCRYPTED_REJECTED_ERROR =
  'Rejected an unencrypted update while encryption is on. If encryption was just turned on from another device, open Pebble there so it can finish.';

const utf8Encoder = new TextEncoder();

function jsonByteLength(value: unknown): number {
  return utf8Encoder.encode(JSON.stringify(value)).byteLength;
}

class DisposedError extends Error {
  constructor() {
    super('Sync was stopped');
    this.name = 'DisposedError';
  }
}

class SetVaultE2eeRefusedError extends Error {
  readonly causeError: HttpSyncError;

  constructor(causeError: HttpSyncError) {
    super(causeError.message);
    this.name = 'SetVaultE2eeRefusedError';
    this.causeError = causeError;
  }
}

interface E2eePendingState {
  remaining: string[] | null;
}

interface DeltaNoteInfo {
  noteId: string;
  count: number;
  compacted: boolean;
  rawUpdate: Uint8Array;
}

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
  retryBaseMs?: number;
  retryMaxMs?: number;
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

function isNonRetryableHttpError(err: unknown): boolean {
  return (
    err instanceof HttpSyncError &&
    err.status >= 400 &&
    err.status < 500 &&
    err.status !== 408 &&
    err.status !== 429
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
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;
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
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private syncInFlight: Promise<void> | null = null;
  private resyncAfterCurrent = false;
  private syncPaused = false;
  private disposed = false;

  constructor(opts: SyncEngineOptions) {
    this.store = opts.store;
    this.adapter = opts.adapter;
    this.outbox = new SyncOutbox(opts.store);
    this.clientId = opts.clientId ?? null;
    this.debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.compactThreshold = opts.compactThreshold ?? DEFAULT_COMPACT_THRESHOLD;
    this.retryBaseMs = opts.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    this.retryMaxMs = opts.retryMaxMs ?? DEFAULT_RETRY_MAX_MS;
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
      this.clearRetryTimer();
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
      this.clearRetryTimer();
    }
  }

  flushOutbox(): Promise<void> {
    return this.outbox.flushPending();
  }

  dispose(): void {
    this.disposed = true;
    this.resyncAfterCurrent = false;
    this.clearDebounce();
    this.clearRetryTimer();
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
    if (this.disposed || this.adapter.name === 'local' || this.syncPaused) {
      return;
    }
    await this.outbox.enqueue(noteId, update);
    if (!this.disposed && this.isOnline() && (!this.e2eeEnabled || this.e2eeKey !== null)) {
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
    const hadPendingEdit = this.debounceTimer !== null;
    this.clearDebounce();
    this.clearRetryTimer();
    if (this.disposed) {
      return;
    }
    if (this.syncInFlight) {
      // The running cycle may have read the queue before that edit arrived.
      this.resyncAfterCurrent ||= hadPendingEdit;
      return this.syncInFlight;
    }

    const run = this.runSyncCycle().finally(() => {
      if (this.syncInFlight === run) {
        this.syncInFlight = null;
      }
      if (this.resyncAfterCurrent) {
        this.resyncAfterCurrent = false;
        if (
          !this.disposed &&
          !this.syncPaused &&
          this.adapter.name !== 'local' &&
          this.isOnline() &&
          (!this.e2eeEnabled || this.e2eeKey !== null)
        ) {
          this.scheduleSync();
        }
      }
    });
    this.syncInFlight = run;
    return run;
  }

  async pull(): Promise<void> {
    await this.pullInternal();
  }

  async push(): Promise<void> {
    const failures = await this.pushInternal();
    if (failures.size > 0) {
      const message = await this.formatRejectedMessage(failures);
      this.setStatus('error', message);
    }
  }

  async finishE2eeMigration(): Promise<void> {
    const failures = await this.finishE2eeMigrationInternal(false);
    if (failures.size > 0) {
      const message = await this.formatRejectedMessage(failures);
      this.setStatus('error', message);
    }
  }

  async enableE2ee(passphrase: string): Promise<string> {
    if (!passphrase) {
      throw new Error('Passphrase is required to enable E2EE');
    }
    this.assertNotDisposed();
    this.clearDebounce();
    this.clearRetryTimer();

    while (this.syncInFlight) {
      await this.syncInFlight.catch(() => undefined);
      this.assertNotDisposed();
    }

    const work = this.runEnableE2ee(passphrase);
    const flight = work.then(
      () => undefined,
      () => undefined,
    );
    this.syncInFlight = flight;

    try {
      return await work;
    } finally {
      if (this.syncInFlight === flight) {
        this.syncInFlight = null;
      }
      if (this.resyncAfterCurrent) {
        this.resyncAfterCurrent = false;
        if (
          !this.disposed &&
          !this.syncPaused &&
          this.adapter.name !== 'local' &&
          this.isOnline() &&
          (!this.e2eeEnabled || this.e2eeKey !== null)
        ) {
          this.scheduleSync();
        }
      }
    }
  }

  async unlockE2ee(passphrase: string): Promise<void> {
    const meta = await this.resolveE2eeMeta();
    if (!meta || !meta.enabled || !meta.kdfSalt || meta.kdfIterations === null) {
      throw new Error('E2EE is not enabled for this vault');
    }

    const salt = base64ToBytes(meta.kdfSalt);
    validateKdfParams(salt, meta.kdfIterations);

    if (!meta.keyCheck) {
      throw new Error(MISSING_KEY_CHECK_ERROR);
    }
    const key = await deriveKey(passphrase, salt, meta.kdfIterations);
    if (!(await verifyKeyCheck(key, meta.keyCheck))) {
      throw new Error('Incorrect E2EE passphrase');
    }

    this.e2eeKey = key;
    this.e2eeEnabled = true;
    this.setStatus(this.adapter.name === 'local' ? 'disabled' : 'idle');
  }

  async unlockE2eeWithRecoveryFile(json: string): Promise<void> {
    const { key, salt, iterations } = await importRecoveryFile(json);
    validateKdfParams(salt, iterations);

    const meta = await this.resolveE2eeMeta();
    if (!meta?.keyCheck) {
      throw new Error(MISSING_KEY_CHECK_ERROR);
    }
    if (!(await verifyKeyCheck(key, meta.keyCheck))) {
      throw new Error('Recovery file does not match this vault');
    }

    this.e2eeKey = key;
    this.e2eeEnabled = true;
    this.setStatus(this.adapter.name === 'local' ? 'disabled' : 'idle');
  }

  private async runEnableE2ee(passphrase: string): Promise<string> {
    this.assertNotDisposed();

    const salt = generateSalt();
    const iterations = PBKDF2_ITERATIONS;
    validateKdfParams(salt, iterations);

    const key = await deriveKey(passphrase, salt, iterations);
    this.assertNotDisposed();
    const keyCheck = await makeKeyCheck(key);
    this.assertNotDisposed();

    if (this.adapter.name !== 'local') {
      await this.pullInternal();
      this.assertNotDisposed();
      if (this.e2eeEnabled) {
        throw new Error(ALREADY_ENCRYPTED_ERROR);
      }
    }

    if (this.adapter.maxPushBytes !== undefined) {
      const docIds = await this.listKnownDocIds();
      this.assertNotDisposed();
      for (const docId of docIds) {
        const snap = await this.loadDocSnapshot(docId);
        this.assertNotDisposed();
        if (!snap || snap.length === 0) {
          continue;
        }
        const entry = await this.getRegistryEntry(docId, true);
        this.assertNotDisposed();
        const entryBytes = entry ? jsonByteLength(entry) : 0;
        const encryptedB64Bytes = Math.ceil((snap.length + 64) / 3) * 4;
        if (encryptedB64Bytes + entryBytes + 1024 > this.adapter.maxPushBytes) {
          const plainEntry = await this.getRegistryEntry(docId, false);
          this.assertNotDisposed();
          const title = plainEntry?.plainIndex?.title || 'Untitled';
          throw new Error(
            `Encryption was not turned on: "${title}" is too large to sync. Split it into smaller notes first.`,
          );
        }
      }
    }

    this.assertNotDisposed();
    await this.writeE2eePending({ remaining: null });
    this.assertNotDisposed();

    const meta: E2eeMeta = {
      enabled: true,
      kdfSalt: bytesToBase64(salt),
      kdfIterations: iterations,
      keyCheck,
    };

    await this.saveE2eeMeta(meta);
    this.assertNotDisposed();
    this.e2eeKey = key;
    this.e2eeEnabled = true;

    if (this.adapter.name !== 'local') {
      try {
        const failures = await this.finishE2eeMigrationInternal(true);
        this.assertNotDisposed();
        if (failures.size > 0) {
          const message = await this.formatRejectedMessage(failures);
          this.setStatus('error', message);
        } else {
          this.setStatus('idle');
        }
      } catch (err) {
        if (err instanceof DisposedError) {
          throw err;
        }
        if (err instanceof SetVaultE2eeRefusedError) {
          await this.setKv(E2EE_PENDING_KV_KEY, '');
          await this.setKv(E2EE_META_KV_KEY, '');
          this.e2eeKey = null;
          this.e2eeEnabled = false;
          this.setStatus('idle');
          if (err.causeError.status === 409) {
            throw new Error(ALREADY_ENCRYPTED_ERROR, { cause: err });
          }
          throw err.causeError;
        }
        const message = err instanceof Error ? err.message : 'Sync failed';
        this.setStatus('error', message);
        this.scheduleRetry(err);
      }
    } else {
      this.setStatus('disabled');
    }

    return exportRecoveryFile(key, salt, iterations);
  }

  private async pullInternal(): Promise<{ registry: NoteRegistryEntry[] }> {
    if (this.adapter.name === 'local') {
      this.setStatus('disabled');
      return { registry: [] };
    }

    await this.hydrateE2eeState();
    this.assertNotDisposed();

    const localMeta = await this.readE2eeMeta();
    this.assertNotDisposed();

    if (hasVaultMetaAdapter(this.adapter)) {
      const vault = await this.adapter.getVault();
      this.assertNotDisposed();
      if (vault.e2ee.enabled) {
        // Without it a wrong key would go unnoticed, so keep the settings stored here.
        if (!vault.e2ee.keyCheck) {
          if (this.e2eeKey) {
            throw new Error(MISSING_KEY_CHECK_ERROR);
          }
          this.e2eeEnabled = true;
          this.setStatus('locked');
          return { registry: [] };
        }
        if (
          this.e2eeKey &&
          vault.e2ee.keyCheck !== (localMeta?.keyCheck ?? null)
        ) {
          const matches = await verifyKeyCheck(this.e2eeKey, vault.e2ee.keyCheck);
          this.assertNotDisposed();
          if (!matches) {
            await this.handleLostE2eeRace(vault.e2ee);
            return { registry: [] };
          }
        }
        this.e2eeEnabled = true;
        await this.saveE2eeMeta(vault.e2ee);
        this.assertNotDisposed();
        if (!this.e2eeKey) {
          this.setStatus('locked');
          return { registry: [] };
        }
      }
    }

    const cursor = await this.getCursor();
    const res = await this.adapter.pull(cursor);
    this.assertNotDisposed();
    const counts = await this.readNoteCounts();
    const pending = await this.readE2eePending();
    const allowPlaintextDuringSwitch = pending !== null && pending.remaining === null;

    for (const delta of res.updates) {
      this.assertNotDisposed();
      if (this.e2eeEnabled && !delta.encrypted && !allowPlaintextDuringSwitch) {
        throw new Error(UNENCRYPTED_REJECTED_ERROR);
      }

      let bytes = deltaBytes(delta);
      if (delta.encrypted) {
        if (!this.e2eeKey) {
          this.e2eeEnabled = true;
          this.setStatus('locked');
          return { registry: [] };
        }
        bytes = await decrypt(this.e2eeKey, bytes);
        this.assertNotDisposed();
      }

      await this.applyRemoteUpdate(delta.noteId, bytes);
      this.assertNotDisposed();
      counts[delta.noteId] = (counts[delta.noteId] ?? 0) + 1;
    }

    this.assertNotDisposed();
    await this.writeNoteCounts(counts);

    const latestSeq = Number(res.latestSeq);
    if (Number.isFinite(latestSeq) && latestSeq > cursor) {
      this.assertNotDisposed();
      await this.setKv(CURSOR_KV_KEY, String(latestSeq));
    }

    return { registry: res.registry };
  }

  private async finishE2eeMigrationInternal(
    fromEnableE2ee: boolean,
  ): Promise<Map<string, string>> {
    const failures = new Map<string, string>();
    let pending = await this.readE2eePending();
    if (!pending) {
      return failures;
    }
    if (!this.e2eeKey) {
      return failures;
    }

    const meta = await this.readE2eeMeta();
    if (!meta || !meta.enabled) {
      this.assertNotDisposed();
      await this.setKv(E2EE_PENDING_KV_KEY, '');
      return failures;
    }

    if (this.adapter.name === 'local') {
      return failures;
    }

    if (pending.remaining === null) {
      if (hasVaultMetaAdapter(this.adapter)) {
        this.assertNotDisposed();
        try {
          await this.adapter.setVaultE2ee(meta);
        } catch (err) {
          if (isNonRetryableHttpError(err)) {
            const httpErr = err as HttpSyncError;
            if (!fromEnableE2ee && httpErr.status === 409) {
              this.assertNotDisposed();
              const vault = await this.adapter.getVault();
              this.assertNotDisposed();
              await this.handleLostE2eeRace(vault.e2ee);
              return failures;
            }
            if (fromEnableE2ee) {
              throw new SetVaultE2eeRefusedError(httpErr);
            }
          }
          throw err;
        }
        this.assertNotDisposed();
      }

      const pullRes = await this.pullInternal();
      this.assertNotDisposed();
      if (this.status === 'locked' || !this.e2eeKey) {
        return failures;
      }

      const docIds = await this.listKnownDocIds();
      this.assertNotDisposed();
      const docIdSet = new Set(docIds);
      const strippedRegistry: NoteRegistryEntry[] = [];

      for (const entry of pullRes.registry) {
        if (entry.plainIndex === undefined) {
          continue;
        }
        let hasLocalContent = false;
        if (docIdSet.has(entry.id)) {
          const snap = await this.loadDocSnapshot(entry.id);
          this.assertNotDisposed();
          hasLocalContent = Boolean(snap && snap.length > 0);
        }
        if (!hasLocalContent) {
          strippedRegistry.push({
            id: entry.id,
            kind: entry.kind,
            deletedAt: entry.deletedAt,
            ...(entry.dailyDate !== undefined ? { dailyDate: entry.dailyDate } : {}),
          });
        }
      }

      if (strippedRegistry.length > 0) {
        const regBatches = chunkPushBatches([], strippedRegistry);
        for (const regBatch of regBatches) {
          this.assertNotDisposed();
          await this.adapter.push(regBatch.updates, regBatch.registry);
          this.assertNotDisposed();
        }
      }

      pending = { remaining: docIds };
      this.assertNotDisposed();
      await this.writeE2eePending(pending);
      this.assertNotDisposed();
    }

    const remainingIds = pending.remaining ?? [];
    if (remainingIds.length === 0) {
      this.assertNotDisposed();
      await this.setKv(E2EE_PENDING_KV_KEY, '');
      return failures;
    }

    await this.ensureFullEnqueueIfNeeded();
    this.assertNotDisposed();

    // Read before the snapshots, so edits made while pushing stay queued.
    const queued = new Map(
      (await this.outbox.peekCollapsed()).map((item) => [item.noteId, item.count]),
    );
    this.assertNotDisposed();

    const compactUpToSeq = await this.getCursor();
    const clientId = await this.getOrCreateClientId();
    const counts = await this.readNoteCounts();
    const remainingSet = new Set(remainingIds);
    const noContentIds: string[] = [];
    const deltas: SyncDelta[] = [];
    const registry: NoteRegistryEntry[] = [];

    for (const docId of remainingIds) {
      this.assertNotDisposed();
      const snap = await this.loadDocSnapshot(docId);
      if (!snap || snap.length === 0) {
        noContentIds.push(docId);
        continue;
      }
      const encrypted = await encrypt(this.e2eeKey, snap);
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

    if (noContentIds.length > 0) {
      for (const id of noContentIds) {
        remainingSet.delete(id);
      }
      this.assertNotDisposed();
      await this.writeE2eePending({ remaining: [...remainingSet] });
      this.assertNotDisposed();
    }

    const batches = chunkPushBatches(deltas, registry);
    for (const pushBatch of batches) {
      this.assertNotDisposed();
      const single = pushBatch.updates.length === 1 ? pushBatch.updates[0] : undefined;
      if (
        single &&
        this.adapter.maxPushBytes !== undefined &&
        jsonByteLength({ updates: pushBatch.updates, registry: pushBatch.registry }) >
          this.adapter.maxPushBytes
      ) {
        failures.set(single.noteId, 'too_large');
        continue;
      }

      let res: {
        ackIds: string[];
        latestSeq: number;
        rejected?: Array<{ noteId: string; reason: string }>;
      };
      try {
        res = await this.adapter.push(pushBatch.updates, pushBatch.registry);
      } catch (err) {
        if (err instanceof HttpSyncError && err.status === 413 && single) {
          failures.set(single.noteId, 'too_large');
          continue;
        }
        throw err;
      }
      this.assertNotDisposed();

      const rejectedIds = new Set<string>();
      if (res.rejected) {
        for (const r of res.rejected) {
          // Stays in `remaining`: the server may still hold readable text of this note.
          rejectedIds.add(r.noteId);
          failures.set(r.noteId, r.reason);
        }
      }

      const ackSet = new Set(res.ackIds);
      const batchAcked = new Map<string, number>();
      for (const d of pushBatch.updates) {
        if (rejectedIds.has(d.noteId)) {
          continue;
        }
        if (ackSet.has(d.clientUpdateId)) {
          counts[d.noteId] = 1;
          const qCount = queued.get(d.noteId) ?? 0;
          if (qCount > 0) {
            batchAcked.set(d.noteId, qCount);
          }
          remainingSet.delete(d.noteId);
        }
      }

      this.assertNotDisposed();
      await this.outbox.ackCounts(batchAcked);
      await this.writeNoteCounts(counts);
      await this.writeE2eePending({ remaining: [...remainingSet] });
    }

    if (remainingSet.size === 0) {
      this.assertNotDisposed();
      await this.setKv(E2EE_PENDING_KV_KEY, '');
    }

    return failures;
  }

  private async pushInternal(): Promise<Map<string, string>> {
    const failures = new Map<string, string>();
    if (this.adapter.name === 'local') {
      return failures;
    }

    await this.hydrateE2eeState();
    this.assertNotDisposed();

    if ((this.e2eeEnabled || this.status === 'locked') && !this.e2eeKey) {
      this.setStatus('locked');
      throw new Error('Cannot push while vault is locked without an unlocked E2EE key');
    }

    await this.ensureFullEnqueueIfNeeded();
    this.assertNotDisposed();
    let batch = await this.outbox.peekCollapsed();
    this.assertNotDisposed();

    if ((await this.store.kv.get(NEEDS_FULL_ENQUEUE_KV_KEY)) === '1') {
      await this.ensureFullEnqueueIfNeeded();
      this.assertNotDisposed();
      batch = await this.outbox.peekCollapsed();
      this.assertNotDisposed();
    }

    if (batch.length === 0) {
      return failures;
    }

    const counts = await this.readNoteCounts();
    const needsCompaction = new Set<string>();
    for (const item of batch) {
      if ((counts[item.noteId] ?? 0) > this.compactThreshold) {
        needsCompaction.add(item.noteId);
      }
    }

    if (needsCompaction.size > 0) {
      await this.pullInternal();
      this.assertNotDisposed();
      // The pull can discover that another device turned encryption on.
      if (this.e2eeEnabled && !this.e2eeKey) {
        throw new Error('Vault is locked: unlock encryption before syncing');
      }
    }

    const compactUpToSeq = await this.getCursor();
    const clientId = await this.getOrCreateClientId();
    const deltas: SyncDelta[] = [];
    const registryMap = new Map<string, NoteRegistryEntry>();
    const deltaNoteMap = new Map<string, DeltaNoteInfo>();

    for (const item of batch) {
      this.assertNotDisposed();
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
        rawUpdate: item.update,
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
      this.assertNotDisposed();
      const single = pushBatch.updates.length === 1 ? pushBatch.updates[0] : undefined;

      if (
        single &&
        this.adapter.maxPushBytes !== undefined &&
        jsonByteLength({ updates: pushBatch.updates, registry: pushBatch.registry }) >
          this.adapter.maxPushBytes
      ) {
        await this.handleTooLargeSingleBatch(
          single,
          pushBatch.registry,
          clientId,
          deltaNoteMap,
          counts,
          failures,
        );
        continue;
      }

      let pushRes: {
        ackIds: string[];
        latestSeq: number;
        rejected?: Array<{ noteId: string; reason: string }>;
      };
      try {
        pushRes = await this.adapter.push(pushBatch.updates, pushBatch.registry);
      } catch (err) {
        if (err instanceof HttpSyncError && err.status === 413 && single) {
          await this.handleTooLargeSingleBatch(
            single,
            pushBatch.registry,
            clientId,
            deltaNoteMap,
            counts,
            failures,
          );
          continue;
        }
        throw err;
      }
      this.assertNotDisposed();

      await this.applyPushResponse(pushRes, deltaNoteMap, counts, failures);
    }

    return failures;
  }

  private async handleTooLargeSingleBatch(
    single: SyncDelta,
    registry: NoteRegistryEntry[],
    clientId: string,
    deltaNoteMap: Map<string, DeltaNoteInfo>,
    counts: Record<string, number>,
    failures: Map<string, string>,
  ): Promise<void> {
    const info = deltaNoteMap.get(single.clientUpdateId);
    if (!info || !info.compacted) {
      failures.set(single.noteId, 'too_large');
      return;
    }

    const fallbackPayload =
      this.e2eeEnabled && this.e2eeKey
        ? await encrypt(this.e2eeKey, info.rawUpdate)
        : info.rawUpdate;

    const fallbackDelta = makeDelta({
      noteId: info.noteId,
      clientId,
      update: fallbackPayload,
      encrypted: this.e2eeEnabled,
    });

    const fallbackBatch: PushBatch = {
      updates: [fallbackDelta],
      registry,
    };

    if (
      this.adapter.maxPushBytes !== undefined &&
      jsonByteLength(fallbackBatch) > this.adapter.maxPushBytes
    ) {
      failures.set(info.noteId, 'too_large');
      return;
    }

    deltaNoteMap.set(fallbackDelta.clientUpdateId, {
      noteId: info.noteId,
      count: info.count,
      compacted: false,
      rawUpdate: info.rawUpdate,
    });

    this.assertNotDisposed();
    let pushRes: {
      ackIds: string[];
      latestSeq: number;
      rejected?: Array<{ noteId: string; reason: string }>;
    };
    try {
      pushRes = await this.adapter.push(fallbackBatch.updates, fallbackBatch.registry);
    } catch (err) {
      if (err instanceof HttpSyncError && err.status === 413) {
        failures.set(info.noteId, 'too_large');
        return;
      }
      throw err;
    }
    this.assertNotDisposed();

    await this.applyPushResponse(pushRes, deltaNoteMap, counts, failures);
  }

  private async applyPushResponse(
    pushRes: {
      ackIds: string[];
      latestSeq: number;
      rejected?: Array<{ noteId: string; reason: string }>;
    },
    deltaNoteMap: Map<string, DeltaNoteInfo>,
    counts: Record<string, number>,
    failures: Map<string, string>,
  ): Promise<void> {
    const rejectedIds = new Set<string>();
    if (pushRes.rejected) {
      for (const r of pushRes.rejected) {
        rejectedIds.add(r.noteId);
        failures.set(r.noteId, r.reason);
      }
    }

    const ackedCounts = new Map<string, number>();
    for (const ackId of pushRes.ackIds) {
      const info = deltaNoteMap.get(ackId);
      if (!info || rejectedIds.has(info.noteId)) {
        continue;
      }
      ackedCounts.set(info.noteId, info.count);
      if (info.compacted) {
        counts[info.noteId] = 1;
      } else {
        counts[info.noteId] = (counts[info.noteId] ?? 0) + 1;
      }
    }

    this.assertNotDisposed();
    await this.outbox.ackCounts(ackedCounts);
    await this.writeNoteCounts(counts);
  }

  private async runSyncCycle(): Promise<void> {
    if (this.disposed) {
      return;
    }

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
      await this.pullInternal();
      this.assertNotDisposed();
      if (this.getStatus() === 'locked' || (this.e2eeEnabled && !this.e2eeKey)) {
        this.setStatus('locked');
        return;
      }

      const migrationFailures = await this.finishE2eeMigrationInternal(false);
      this.assertNotDisposed();
      if (this.getStatus() === 'locked' || (this.e2eeEnabled && !this.e2eeKey)) {
        this.setStatus('locked');
        return;
      }

      const pushFailures = await this.pushInternal();
      this.assertNotDisposed();

      const allFailures = new Map<string, string>([
        ...migrationFailures,
        ...pushFailures,
      ]);
      this.retryAttempt = 0;
      if (allFailures.size > 0) {
        const message = await this.formatRejectedMessage(allFailures);
        this.setStatus('error', message);
        return;
      }

      this.setStatus('synced');
      this.onSyncSuccess?.(new Date().toISOString());
    } catch (err) {
      if (this.disposed) {
        throw err;
      }
      const message = err instanceof Error ? err.message : 'Sync failed';
      this.setStatus('error', message);
      this.scheduleRetry(err);
      throw err;
    }
  }

  private async formatRejectedMessage(failures: Map<string, string>): Promise<string> {
    const tooLargeIds: string[] = [];
    let otherCount = 0;

    for (const [noteId, reason] of failures.entries()) {
      if (reason === 'too_large') {
        tooLargeIds.push(noteId);
      } else {
        otherCount += 1;
      }
    }

    const parts: string[] = [];
    if (tooLargeIds.length === 1) {
      const noteId = tooLargeIds[0]!;
      const entry = await this.getRegistryEntry(noteId, false);
      const title = entry?.plainIndex?.title || 'Untitled';
      parts.push(
        `"${title}" is too large to sync and stays on this device only. Split it into smaller notes.`,
      );
    } else if (tooLargeIds.length > 1) {
      parts.push(
        `${tooLargeIds.length} notes are too large to sync and stay on this device only. Split them into smaller notes.`,
      );
    }

    if (otherCount === 1) {
      parts.push('The sync server did not accept 1 note. It stays on this device only.');
    } else if (otherCount > 1) {
      parts.push(
        `The sync server did not accept ${otherCount} notes. They stay on this device only.`,
      );
    }

    return parts.join(' ');
  }

  private async handleLostE2eeRace(serverMeta: E2eeMeta): Promise<void> {
    this.e2eeKey = null;
    this.e2eeEnabled = true;
    await this.setKv(E2EE_PENDING_KV_KEY, '');
    await this.setKv(NEEDS_FULL_ENQUEUE_KV_KEY, '1');
    await this.saveE2eeMeta(serverMeta);
    this.setStatus('locked');
  }

  /** All stored sync state goes through here, so a stopped engine writes nothing. */
  private async setKv(key: string, value: string): Promise<void> {
    this.assertNotDisposed();
    await this.store.kv.set(key, value);
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new DisposedError();
    }
  }

  private scheduleSync(): void {
    if (this.disposed || this.syncPaused || this.adapter.name === 'local') {
      return;
    }
    this.clearDebounce();
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.disposed || this.syncPaused) {
        return;
      }
      if (this.syncInFlight) {
        this.resyncAfterCurrent = true;
        return;
      }
      void this.syncNow().catch(() => {
        // Status is already updated to 'error' inside runSyncCycle
      });
    }, this.debounceMs);
  }

  private scheduleRetry(err: unknown): void {
    if (
      this.disposed ||
      this.syncPaused ||
      this.adapter.name === 'local' ||
      !this.isOnline() ||
      this.status === 'locked' ||
      (this.e2eeEnabled && !this.e2eeKey) ||
      isNonRetryableHttpError(err)
    ) {
      return;
    }
    this.clearRetryTimer();
    const delay = Math.min(this.retryMaxMs, this.retryBaseMs * 2 ** this.retryAttempt);
    this.retryAttempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.disposed || this.syncPaused) {
        return;
      }
      void this.syncNow().catch(() => {
        // Status and next retry are handled inside runSyncCycle
      });
    }, delay);
  }

  private clearDebounce(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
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
    this.assertNotDisposed();
    await this.setKv(NEEDS_FULL_ENQUEUE_KV_KEY, '');
  }

  /** Reads from this device whether encryption is on, without asking the server. */
  async hydrateE2eeState(): Promise<void> {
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
        if (!vault.e2ee.keyCheck) {
          throw new Error(MISSING_KEY_CHECK_ERROR);
        }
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
    await this.setKv(E2EE_META_KV_KEY, JSON.stringify(meta));
  }

  private async readE2eePending(): Promise<E2eePendingState | null> {
    const raw = await this.store.kv.get(E2EE_PENDING_KV_KEY);
    if (!raw) {
      return null;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { remaining: null };
      }
      const rem = (parsed as { remaining?: unknown }).remaining;
      if (rem === null) {
        return { remaining: null };
      }
      if (Array.isArray(rem)) {
        return {
          remaining: rem.filter((item): item is string => typeof item === 'string'),
        };
      }
      return { remaining: null };
    } catch {
      return { remaining: null };
    }
  }

  private async writeE2eePending(state: E2eePendingState): Promise<void> {
    await this.setKv(E2EE_PENDING_KV_KEY, JSON.stringify(state));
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
    await this.setKv(NOTE_COUNTS_KV_KEY, JSON.stringify(counts));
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
    await this.setKv(CLIENT_ID_KV_KEY, created);
    return created;
  }
}
