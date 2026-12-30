import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEVICE_REMOVED_MESSAGE,
  HttpSyncAdapter,
  HttpSyncError,
  MemoryDocStore,
  NEEDS_FULL_ENQUEUE_KV_KEY,
  SupabaseAdapter,
  SyncOutbox,
  SyncTimeoutError,
  bytesToBase64,
  toRegistryEntry,
  withTimeout,
  type NoteMeta,
  type SupabaseAuthStorage,
  type SyncDelta,
} from '../src/index';

interface CreateClientCall {
  url: string;
  key: string;
  options?: {
    global?: {
      fetch?: typeof fetch;
    };
  };
}

const createClientCalls: CreateClientCall[] = [];

vi.mock('@supabase/supabase-js', () => ({
  createClient: (url: string, key: string, options?: CreateClientCall['options']) => {
    createClientCalls.push({ url, key, options });
    return {
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
      },
    } as unknown as SupabaseClient;
  },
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

function makeMemoryStorage(): SupabaseAuthStorage {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('withTimeout', () => {
  it('resolves when operation finishes in time', async () => {
    const result = await withTimeout(1000, async () => 'ok');
    expect(result).toBe('ok');
  });

  it('rejects with SyncTimeoutError even when callee ignores AbortSignal', async () => {
    let observedSignal: AbortSignal | undefined;
    const promise = withTimeout(20, (signal) => {
      observedSignal = signal;
      return new Promise<string>(() => {
        // Never resolves and ignores signal
      });
    });

    await expect(promise).rejects.toThrow(SyncTimeoutError);
    await expect(promise).rejects.toThrow('The sync server did not answer in time');
    expect(observedSignal?.aborted).toBe(true);
  });
});

describe('HttpSyncAdapter timeouts and rejected items', () => {
  it('rejects hanging fetch within requestTimeoutMs', async () => {
    const hangingFetch: typeof fetch = () => new Promise<Response>(() => {});
    const adapter = new HttpSyncAdapter({
      baseUrl: 'https://sync.example.com',
      getToken: () => 'tok',
      fetchImpl: hangingFetch,
      requestTimeoutMs: 25,
    });

    await expect(adapter.pull(0)).rejects.toThrow(SyncTimeoutError);
  });

  it('tells a removed device what happened instead of showing the HTTP status', async () => {
    const adapter = new HttpSyncAdapter({
      baseUrl: 'https://sync.example.com',
      getToken: () => 'tok',
      fetchImpl: async () => new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 }),
    });

    await expect(adapter.pull(0)).rejects.toMatchObject({
      status: 401,
      message: DEVICE_REMOVED_MESSAGE,
    });
  });

  it('rejects hanging response body within requestTimeoutMs', async () => {
    const hangingBodyFetch: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start() {
            // Never closes or enqueues
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const adapter = new HttpSyncAdapter({
      baseUrl: 'https://sync.example.com',
      getToken: () => 'tok',
      fetchImpl: hangingBodyFetch,
      requestTimeoutMs: 25,
    });

    await expect(adapter.pull(0)).rejects.toThrow(SyncTimeoutError);
  });

  it('healthCheck returns ok: false with timeout message on hanging fetch or body', async () => {
    const hangingBodyFetch: typeof fetch = async () =>
      new Response(
        new ReadableStream({
          start() {},
        }),
        { status: 200 },
      );

    const adapter = new HttpSyncAdapter({
      baseUrl: 'https://sync.example.com',
      fetchImpl: hangingBodyFetch,
      requestTimeoutMs: 25,
    });

    const res = await adapter.healthCheck();
    expect(res.ok).toBe(false);
    expect(res.message).toBe('The sync server did not answer in time');
  });

  it('exposes maxPushBytes = 2 MiB and joins rejected lists across push batches', async () => {
    const medB64 = bytesToBase64(new Uint8Array(900_000).fill(5));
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
        payloadB64: medB64,
        encrypted: false,
        createdAt: '2026-01-01T00:00:02.000Z',
      },
    ];

    const fetchMock = vi
      .fn<typeof fetch>()
      // Batch 1: returns rejected
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ackIds: ['u1'],
            latestSeq: 1,
            rejected: [{ noteId: 'n1', reason: 'too large' }],
          }),
          { status: 200 },
        ),
      )
      // Batch 2: older server omits rejected
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ackIds: ['u2'],
            latestSeq: 2,
          }),
          { status: 200 },
        ),
      )
      // Batch 3: returns rejected
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ackIds: ['u3'],
            latestSeq: 3,
            rejected: [{ noteId: 'n3', reason: 'invalid' }],
          }),
          { status: 200 },
        ),
      );

    const adapter = new HttpSyncAdapter({
      baseUrl: 'https://sync.example.com',
      getToken: () => 'tok',
      fetchImpl: fetchMock,
    });

    expect(adapter.maxPushBytes).toBe(2 * 1024 * 1024);

    const res = await adapter.push(deltas, []);
    expect(res.ackIds).toEqual(['u1', 'u2', 'u3']);
    expect(res.latestSeq).toBe(3);
    expect(res.rejected).toEqual([
      { noteId: 'n1', reason: 'too large' },
      { noteId: 'n3', reason: 'invalid' },
    ]);
  });
});

describe('SupabaseAdapter fetch wrapper', () => {
  it('strips content-encoding/length, handles null-body statuses, honours init.signal, and times out at 60s', async () => {
    createClientCalls.length = 0;
    new SupabaseAdapter({
      url: 'https://proj.supabase.co',
      anonKey: 'anon-key',
      storage: makeMemoryStorage(),
    });

    const timedFetch = createClientCalls[0]?.options?.global?.fetch;
    expect(timedFetch).toBeTypeOf('function');
    if (!timedFetch) {
      throw new Error('Expected global.fetch to be passed to createClient');
    }

    // 1. Copies headers without content-encoding and content-length, reads body
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('{"ok":true}', {
        status: 200,
        statusText: 'OK',
        headers: {
          'Content-Type': 'application/json',
          'Content-Encoding': 'gzip',
          'Content-Length': '999',
          'X-Custom': 'yes',
        },
      }),
    );

    const res200 = await timedFetch('https://proj.supabase.co/rest/v1/notes');
    expect(res200.status).toBe(200);
    expect(res200.statusText).toBe('OK');
    expect(res200.headers.get('content-encoding')).toBeNull();
    expect(res200.headers.get('content-length')).toBeNull();
    expect(res200.headers.get('x-custom')).toBe('yes');
    expect(await res200.text()).toBe('{"ok":true}');

    // 2. 204 returns null body without throwing
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, { status: 204, statusText: 'No Content' }),
    );
    const res204 = await timedFetch('https://proj.supabase.co/rest/v1/notes');
    expect(res204.status).toBe(204);
    expect(res204.body).toBeNull();

    // 3. Honours caller init.signal
    const callerController = new AbortController();
    let seenSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce((_input, init) => {
      seenSignal = init?.signal ?? undefined;
      return new Promise<Response>((_resolve, reject) => {
        seenSignal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    const abortedReq = timedFetch('https://proj.supabase.co/rest/v1/notes', {
      signal: callerController.signal,
    });
    callerController.abort();
    await expect(abortedReq).rejects.toThrow(/Aborted/i);
    expect(seenSignal?.aborted).toBe(true);

    // 4. Times out at 60,000 ms on hanging body
    vi.useFakeTimers();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start() {},
        }),
        { status: 200 },
      ),
    );
    const hangingPromise = timedFetch('https://proj.supabase.co/rest/v1/notes');
    const assertion = expect(hangingPromise).rejects.toThrow(SyncTimeoutError);
    await vi.advanceTimersByTimeAsync(60_000);
    await assertion;
  });
});

describe('SyncOutbox damaged queue handling', () => {
  it('sets sync:needsFullEnqueue BEFORE overwriting invalid JSON outbox', async () => {
    const store = new MemoryDocStore();
    await store.kv.set('sync:outbox:v1', '{not-valid-json');

    const writeOrder: string[] = [];
    const origSet = store.kv.set.bind(store.kv);
    store.kv.set = async (k: string, v: string) => {
      writeOrder.push(`${k}=${v}`);
      return origSet(k, v);
    };

    const outbox = new SyncOutbox(store);
    const doc = new Y.Doc();
    doc.getText('body').insert(0, 'fresh');
    await outbox.enqueue('n1', Y.encodeStateAsUpdate(doc));

    const needsIdx = writeOrder.findIndex((entry) =>
      entry.startsWith(`${NEEDS_FULL_ENQUEUE_KV_KEY}=1`),
    );
    const outboxIdx = writeOrder.findIndex((entry) => entry.startsWith('sync:outbox:v1='));
    expect(needsIdx).toBeGreaterThanOrEqual(0);
    expect(outboxIdx).toBeGreaterThan(needsIdx);
  });

  it('sets sync:needsFullEnqueue for non-array values and carries on with readable entries', async () => {
    const store = new MemoryDocStore();
    const doc = new Y.Doc();
    doc.getText('body').insert(0, 'readable');
    const validB64 = bytesToBase64(Y.encodeStateAsUpdate(doc));

    await store.kv.set(
      'sync:outbox:v1',
      JSON.stringify({
        badObj: 'not-an-array',
        mixed: [validB64, 42],
      }),
    );

    const outbox = new SyncOutbox(store);
    const collapsed = await outbox.peekCollapsed();
    expect(await store.kv.get(NEEDS_FULL_ENQUEUE_KV_KEY)).toBe('1');
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]?.noteId).toBe('mixed');
  });

  it('does not flag empty or missing outbox as damaged', async () => {
    const store = new MemoryDocStore();
    const outbox = new SyncOutbox(store);
    expect(await outbox.peekCollapsed()).toEqual([]);
    expect(await store.kv.get(NEEDS_FULL_ENQUEUE_KV_KEY)).toBeNull();

    await store.kv.set('sync:outbox:v1', '');
    expect(await outbox.peekCollapsed()).toEqual([]);
    expect(await store.kv.get(NEEDS_FULL_ENQUEUE_KV_KEY)).toBeNull();
  });

  it('drops only undecodable note entries in peekCollapsed and keeps other notes', async () => {
    const store = new MemoryDocStore();
    const doc = new Y.Doc();
    doc.getText('body').insert(0, 'good note');
    const goodB64 = bytesToBase64(Y.encodeStateAsUpdate(doc));

    await store.kv.set(
      'sync:outbox:v1',
      JSON.stringify({
        badNote: ['!!!not-base64!!!'],
        goodNote: [goodB64],
      }),
    );

    const outbox = new SyncOutbox(store);
    const collapsed = await outbox.peekCollapsed();

    expect(await store.kv.get(NEEDS_FULL_ENQUEUE_KV_KEY)).toBe('1');
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]?.noteId).toBe('goodNote');

    const storedAfter = JSON.parse((await store.kv.get('sync:outbox:v1')) ?? '{}') as Record<
      string,
      unknown
    >;
    expect(storedAfter.badNote).toBeUndefined();
    expect(storedAfter.goodNote).toEqual([goodB64]);
  });
});

describe('SupabaseAdapter encryption guards', () => {
  it('setVaultE2ee throws 409 when E2EE is already enabled with a different keyCheck, and no-ops when identical', async () => {
    const updateUserSpy = vi.fn().mockResolvedValue({ error: null });
    const mockClient = {
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: {
            user: {
              id: 'user-1',
              user_metadata: {
                pebble_e2ee: {
                  enabled: true,
                  kdfSalt: 'salt-1',
                  kdfIterations: 600_000,
                  keyCheck: 'check-1',
                },
              },
            },
          },
          error: null,
        }),
        updateUser: updateUserSpy,
      },
    } as unknown as SupabaseClient;

    const adapter = new SupabaseAdapter({
      url: 'https://proj.supabase.co',
      anonKey: 'anon-key',
      storage: makeMemoryStorage(),
      client: mockClient,
    });

    // Identical keyCheck returns without calling updateUser
    await adapter.setVaultE2ee({
      enabled: true,
      kdfSalt: 'salt-1',
      kdfIterations: 600_000,
      keyCheck: 'check-1',
    });
    expect(updateUserSpy).not.toHaveBeenCalled();

    // Different keyCheck throws 409
    await expect(
      adapter.setVaultE2ee({
        enabled: true,
        kdfSalt: 'salt-2',
        kdfIterations: 600_000,
        keyCheck: 'check-2',
      }),
    ).rejects.toMatchObject({
      name: 'HttpSyncError',
      status: 409,
      message: 'Encryption is already on for this vault',
    });
    expect(updateUserSpy).not.toHaveBeenCalled();
  });

  it('push throws 409 before writing anything when E2EE is enabled and updates are unencrypted or registry has plainIndex', async () => {
    const fromSpy = vi.fn();
    const mockClient = {
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: {
            user: {
              id: 'user-1',
              user_metadata: {
                pebble_e2ee: {
                  enabled: true,
                  kdfSalt: 'salt-1',
                  kdfIterations: 600_000,
                  keyCheck: 'check-1',
                },
              },
            },
          },
          error: null,
        }),
      },
      from: fromSpy,
    } as unknown as SupabaseClient;

    const adapter = new SupabaseAdapter({
      url: 'https://proj.supabase.co',
      anonKey: 'anon-key',
      storage: makeMemoryStorage(),
      client: mockClient,
    });

    const unencryptedDelta: SyncDelta = {
      clientUpdateId: 'u1',
      noteId: 'n1',
      clientId: 'c1',
      payloadB64: bytesToBase64(new Uint8Array([1, 2, 3])),
      encrypted: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const err1 = await adapter.push([unencryptedDelta], []).catch((e: unknown) => e);
    expect(err1).toBeInstanceOf(HttpSyncError);
    expect((err1 as HttpSyncError).status).toBe(409);
    expect((err1 as HttpSyncError).message).toBe(
      'Unencrypted updates are rejected when E2EE is enabled',
    );
    expect(fromSpy).not.toHaveBeenCalled();

    const plainEntry = toRegistryEntry(makeNoteMeta('n1'), false);
    const err2 = await adapter.push([], [plainEntry]).catch((e: unknown) => e);
    expect(err2).toBeInstanceOf(HttpSyncError);
    expect((err2 as HttpSyncError).status).toBe(409);
    expect(fromSpy).not.toHaveBeenCalled();
  });
});
