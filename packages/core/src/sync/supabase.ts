import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { NoteKind, NoteRegistryEntry, SyncAdapter, SyncDelta } from '../types';
import type { E2eeMeta, VaultInfo, VaultMetaAdapter } from './adapter';
import { validateEdgeUrl } from './adapter';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToPgHex,
  pgHexToBytes,
} from './codec';
import { HttpSyncError } from './http';
import { withTimeout } from './timeout';

const SUPABASE_FETCH_TIMEOUT_MS = 60_000;
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function createTimedFetch(timeoutMs: number): typeof fetch {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const callerSignal = init?.signal;
    return withTimeout(timeoutMs, async (timeoutSignal) => {
      const combined = new AbortController();
      const onTimeoutAbort = (): void => {
        combined.abort(timeoutSignal.reason);
      };
      const onCallerAbort = (): void => {
        combined.abort(callerSignal?.reason);
      };

      if (callerSignal) {
        if (callerSignal.aborted) {
          combined.abort(callerSignal.reason);
        } else {
          callerSignal.addEventListener('abort', onCallerAbort, { once: true });
        }
      }
      if (timeoutSignal.aborted) {
        combined.abort(timeoutSignal.reason);
      } else {
        timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true });
      }

      try {
        const res = await globalThis.fetch(input, {
          ...init,
          signal: combined.signal,
        });
        const headers = new Headers(res.headers);
        headers.delete('content-encoding');
        headers.delete('content-length');

        if (NULL_BODY_STATUSES.has(res.status)) {
          return new Response(null, {
            status: res.status,
            statusText: res.statusText,
            headers,
          });
        }

        const body = await res.arrayBuffer();
        return new Response(body, {
          status: res.status,
          statusText: res.statusText,
          headers,
        });
      } finally {
        timeoutSignal.removeEventListener('abort', onTimeoutAbort);
        callerSignal?.removeEventListener('abort', onCallerAbort);
      }
    });
  };
}

function readE2eeMetaFromUser(user: { user_metadata?: Record<string, unknown> }): E2eeMeta {
  const rawMeta = user.user_metadata?.pebble_e2ee as Partial<E2eeMeta> | undefined;
  return rawMeta
    ? {
        enabled: Boolean(rawMeta.enabled),
        kdfSalt: typeof rawMeta.kdfSalt === 'string' ? rawMeta.kdfSalt : null,
        kdfIterations:
          typeof rawMeta.kdfIterations === 'number' ? rawMeta.kdfIterations : null,
        keyCheck: typeof rawMeta.keyCheck === 'string' ? rawMeta.keyCheck : null,
      }
    : { ...DEFAULT_E2EE_META };
}

export interface SupabaseAuthStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

export interface SupabaseAdapterOptions {
  url: string;
  anonKey: string;
  storage: SupabaseAuthStorage;
  client?: SupabaseClient;
}

interface NoteRow {
  id: string;
  kind: NoteKind;
  daily_date: string | null;
  title: string | null;
  tags: string[] | null;
  pinned: boolean | null;
  archived: boolean | null;
  deleted_at: string | null;
}

interface NoteUpdateRow {
  seq: number | string;
  client_update_id: string;
  note_id: string;
  client_id: string;
  payload: string;
  encrypted: boolean;
  is_snapshot?: boolean;
  created_at: string;
}

const DEFAULT_E2EE_META: E2eeMeta = {
  enabled: false,
  kdfSalt: null,
  kdfIterations: null,
  keyCheck: null,
};

/**
 * SyncAdapter backed by Supabase PostgREST + Auth.
 * Derives user_id strictly from supabase.auth.getUser() and uses the provided
 * SecureStore-backed auth storage (never localStorage).
 */
export class SupabaseAdapter implements SyncAdapter, VaultMetaAdapter {
  readonly name = 'supabase';
  private readonly client: SupabaseClient;

  constructor(opts: SupabaseAdapterOptions) {
    const validatedUrl = validateEdgeUrl(opts.url);
    this.client =
      opts.client ??
      createClient(validatedUrl, opts.anonKey, {
        auth: {
          storage: opts.storage,
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
        global: {
          fetch: createTimedFetch(SUPABASE_FETCH_TIMEOUT_MS),
        },
      });
  }

  async sendOtp(email: string): Promise<void> {
    const { error } = await this.client.auth.signInWithOtp({ email });
    if (error) {
      throw new Error(`Supabase OTP send failed: ${error.message}`);
    }
  }

  async verifyOtp(email: string, token: string): Promise<void> {
    const { error } = await this.client.auth.verifyOtp({
      email,
      token,
      type: 'email',
    });
    if (error) {
      throw new Error(`Supabase OTP verify failed: ${error.message}`);
    }
  }

  async signOut(): Promise<void> {
    const { error } = await this.client.auth.signOut();
    if (error) {
      throw new Error(`Supabase sign out failed: ${error.message}`);
    }
  }

  async getVault(): Promise<VaultInfo> {
    const user = await this.requireUser();
    return {
      vaultId: user.id,
      e2ee: readE2eeMetaFromUser(user),
    };
  }

  async setVaultE2ee(meta: E2eeMeta): Promise<void> {
    const user = await this.requireUser();
    const existing = readE2eeMetaFromUser(user);
    if (existing.enabled) {
      if (meta.enabled && existing.keyCheck === meta.keyCheck) {
        return;
      }
      throw new HttpSyncError(409, 'Encryption is already on for this vault');
    }
    const { error } = await this.client.auth.updateUser({
      data: {
        pebble_e2ee: {
          enabled: meta.enabled,
          kdfSalt: meta.kdfSalt,
          kdfIterations: meta.kdfIterations,
          keyCheck: meta.keyCheck,
        },
      },
    });
    if (error) {
      throw new Error(`Failed to update E2EE metadata: ${error.message}`);
    }
  }

  async pull(sinceSeq: number): Promise<{
    updates: SyncDelta[];
    registry: NoteRegistryEntry[];
    latestSeq: number;
  }> {
    const user = await this.requireUser();
    const userId = user.id;

    let cursor = sinceSeq;
    const updates: SyncDelta[] = [];
    const PAGE_SIZE = 500;

    while (true) {
      const { data, error } = await this.client
        .from('note_updates')
        .select(
          'seq, client_update_id, note_id, client_id, payload, encrypted, is_snapshot, created_at',
        )
        .eq('user_id', userId)
        .gt('seq', cursor)
        .order('seq', { ascending: true })
        .limit(PAGE_SIZE);

      if (error) {
        throw new Error(`Supabase pull updates failed: ${error.message}`);
      }

      const rows = (data ?? []) as NoteUpdateRow[];
      for (const row of rows) {
        const seq = Number(row.seq);
        if (Number.isFinite(seq) && seq > cursor) {
          cursor = seq;
        }
        const bytes = pgHexToBytes(row.payload);
        const delta: SyncDelta = {
          seq,
          clientUpdateId: row.client_update_id,
          noteId: row.note_id,
          clientId: row.client_id,
          payloadB64: bytesToBase64(bytes),
          encrypted: Boolean(row.encrypted),
          createdAt: row.created_at,
        };
        if (row.is_snapshot) {
          delta.isSnapshot = true;
        }
        updates.push(delta);
      }

      if (rows.length < PAGE_SIZE) {
        break;
      }
    }

    const { data: noteData, error: noteError } = await this.client
      .from('notes')
      .select('id, kind, daily_date, title, tags, pinned, archived, deleted_at')
      .eq('user_id', userId);

    if (noteError) {
      throw new Error(`Supabase pull registry failed: ${noteError.message}`);
    }

    const noteRows = (noteData ?? []) as NoteRow[];
    const registry: NoteRegistryEntry[] = noteRows.map((row) => {
      const entry: NoteRegistryEntry = {
        id: row.id,
        kind: row.kind,
        deletedAt: row.deleted_at,
      };
      if (row.daily_date !== null) {
        entry.dailyDate = row.daily_date;
      }
      const hasPlainIndex =
        row.title !== null ||
        row.pinned !== null ||
        row.archived !== null ||
        (Array.isArray(row.tags) && row.tags.length > 0);
      if (hasPlainIndex) {
        entry.plainIndex = {
          title: row.title ?? '',
          tags: Array.isArray(row.tags) ? row.tags : [],
          pinned: Boolean(row.pinned),
          archived: Boolean(row.archived),
        };
      }
      return entry;
    });

    return {
      updates,
      registry,
      latestSeq: cursor,
    };
  }

  async push(
    updates: SyncDelta[],
    registry: NoteRegistryEntry[],
  ): Promise<{ ackIds: string[]; latestSeq: number }> {
    const user = await this.requireUser();
    const userId = user.id;
    const e2ee = readE2eeMetaFromUser(user);
    if (e2ee.enabled) {
      const hasUnencryptedUpdate = updates.some((u) => !u.encrypted);
      const hasPlainIndex = registry.some((r) => r.plainIndex !== undefined);
      if (hasUnencryptedUpdate || hasPlainIndex) {
        throw new HttpSyncError(
          409,
          'Unencrypted updates are rejected when E2EE is enabled',
        );
      }
    }

    if (registry.length > 0) {
      const noteRows = registry.map((entry) => ({
        id: entry.id,
        user_id: userId,
        kind: entry.kind,
        daily_date: entry.dailyDate ?? null,
        deleted_at: entry.deletedAt,
        title: entry.plainIndex ? entry.plainIndex.title : null,
        tags: entry.plainIndex ? entry.plainIndex.tags : [],
        pinned: entry.plainIndex ? entry.plainIndex.pinned : null,
        archived: entry.plainIndex ? entry.plainIndex.archived : null,
      }));

      const { error: regError } = await this.client
        .from('notes')
        .upsert(noteRows, { onConflict: 'id' });

      if (regError) {
        throw new Error(`Supabase push registry failed: ${regError.message}`);
      }
    }

    if (updates.length === 0) {
      return { ackIds: [], latestSeq: 0 };
    }

    const updateRows = updates.map((delta) => ({
      client_update_id: delta.clientUpdateId,
      note_id: delta.noteId,
      user_id: userId,
      client_id: delta.clientId,
      payload: bytesToPgHex(base64ToBytes(delta.payloadB64)),
      encrypted: delta.encrypted,
      is_snapshot: delta.isSnapshot ?? false,
      created_at: delta.createdAt,
    }));

    const { data: insertedData, error: pushError } = await this.client
      .from('note_updates')
      .upsert(updateRows, {
        onConflict: 'client_update_id',
        ignoreDuplicates: true,
      })
      .select('seq, client_update_id, note_id');

    if (pushError) {
      throw new Error(`Supabase push updates failed: ${pushError.message}`);
    }

    const insertedRows = (insertedData ?? []) as Array<{
      seq: number | string;
      client_update_id: string;
      note_id: string;
    }>;

    const seqByClientUpdateId = new Map<string, number>();
    let latestSeq = 0;
    for (const row of insertedRows) {
      const seq = Number(row.seq);
      if (Number.isFinite(seq)) {
        seqByClientUpdateId.set(row.client_update_id, seq);
        if (seq > latestSeq) {
          latestSeq = seq;
        }
      }
    }

    for (const delta of updates) {
      if (!delta.isSnapshot || typeof delta.compactUpToSeq !== 'number') {
        continue;
      }

      let newSeq = seqByClientUpdateId.get(delta.clientUpdateId);
      if (typeof newSeq !== 'number' || !Number.isFinite(newSeq)) {
        const { data: lookupRow, error: lookupErr } = await this.client
          .from('note_updates')
          .select('seq')
          .eq('user_id', userId)
          .eq('client_update_id', delta.clientUpdateId)
          .maybeSingle();

        if (!lookupErr && lookupRow && lookupRow.seq !== undefined && lookupRow.seq !== null) {
          const coerced = Number(lookupRow.seq);
          if (Number.isFinite(coerced)) {
            newSeq = coerced;
          }
        }
      }

      if (typeof newSeq === 'number' && Number.isFinite(newSeq)) {
        await this.client
          .from('note_updates')
          .delete()
          .eq('user_id', userId)
          .eq('note_id', delta.noteId)
          .lte('seq', delta.compactUpToSeq)
          .lt('seq', newSeq);

        if (delta.encrypted) {
          await this.client
            .from('note_updates')
            .delete()
            .eq('user_id', userId)
            .eq('note_id', delta.noteId)
            .eq('encrypted', false)
            .lt('seq', newSeq);
        }
      }
    }

    return {
      ackIds: updates.map((u) => u.clientUpdateId),
      latestSeq,
    };
  }

  async healthCheck(): Promise<{ ok: boolean; latencyMs: number; message?: string }> {
    const start = Date.now();
    try {
      await this.requireUser();
      const { error } = await this.client.from('notes').select('id').limit(1);
      const latencyMs = Date.now() - start;
      if (error) {
        return { ok: false, latencyMs, message: error.message };
      }
      return { ok: true, latencyMs };
    } catch (err) {
      const latencyMs = Date.now() - start;
      return {
        ok: false,
        latencyMs,
        message: err instanceof Error ? err.message : 'Supabase health check failed',
      };
    }
  }

  private async requireUser() {
    const { data, error } = await this.client.auth.getUser();
    if (error || !data.user) {
      throw new Error('Supabase user is not signed in');
    }
    return data.user;
  }
}
