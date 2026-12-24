import { bytesToBase64, zipVault } from '@pebble/core';
import { describe, expect, it, vi } from 'vitest';
import {
  createCapacitorPlatformBridge,
  type CapacitorAppBackPlugin,
} from '../src/capacitorBridge';
import type { PebbleNativePlugin } from '../src/pebbleNative';

function createMockNative(overrides?: Partial<PebbleNativePlugin>): PebbleNativePlugin {
  return {
    getSystemAccentSeed: vi.fn(async () => ({ seed: '#336699' })),
    secureGet: vi.fn(async () => ({ value: null })),
    secureSet: vi.fn(async () => undefined),
    secureDel: vi.fn(async () => undefined),
    peekCaptureInbox: vi.fn(async () => ({ items: [] })),
    ackCaptureInbox: vi.fn(async () => undefined),
    publishWidgetSnapshot: vi.fn(async () => undefined),
    takePendingQuickCapture: vi.fn(async () => ({ text: null })),
    saveExportZip: vi.fn(async () => ({ saved: true })),
    pickImportFiles: vi.fn(async () => ({ files: null })),
    addListener: vi.fn(async () => ({ remove: vi.fn(async () => undefined) })),
    ...overrides,
  };
}

describe('CapacitorPlatformBridge', () => {
  it('exposes accurate PlatformCapabilities for ios and android', async () => {
    const native = createMockNative();
    const iosBridge = createCapacitorPlatformBridge({ platform: 'ios', native });
    const androidBridge = createCapacitorPlatformBridge({ platform: 'android', native });

    expect(iosBridge.capabilities).toEqual({
      windowMaterial: 'none',
      globalShortcut: false,
      tray: false,
      systemAccent: false,
      shareTarget: true,
      widget: true,
      secureStore: true,
      nativeFs: true,
    });
    expect(androidBridge.capabilities.systemAccent).toBe(true);

    await expect(iosBridge.getSystemAccentSeed()).resolves.toBeNull();
    expect(native.getSystemAccentSeed).not.toHaveBeenCalled();

    await expect(androidBridge.getSystemAccentSeed()).resolves.toBe('#336699');
    expect(native.getSystemAccentSeed).toHaveBeenCalledTimes(1);
  });

  it('validates secureStore keys/values, redacts secrets on error, and fails closed', async () => {
    const secretValue = 'super-secret-passphrase-value';
    const native = createMockNative({
      secureGet: vi.fn(async () => {
        throw new Error('Keystore locked');
      }),
      secureSet: vi.fn(async () => {
        throw new Error(`hardware error while writing ${secretValue}`);
      }),
      secureDel: vi.fn(async () => {
        throw new Error('Keystore unavailable');
      }),
    });
    const bridge = createCapacitorPlatformBridge({ platform: 'android', native });

    await expect(bridge.secureStore.set('', 'abc')).rejects.toThrow('Invalid secure store key');
    await expect(bridge.secureStore.set('bad/key', 'abc')).rejects.toThrow(
      'Invalid secure store key',
    );
    await expect(bridge.secureStore.set('k'.repeat(129), 'abc')).rejects.toThrow(
      'Invalid secure store key',
    );
    await expect(bridge.secureStore.set('valid:key', 'bad\0val')).rejects.toThrow(
      'Invalid secure store value',
    );
    await expect(bridge.secureStore.set('valid:key', 'a'.repeat(65_537))).rejects.toThrow(
      '64 KiB limit',
    );

    await expect(bridge.secureStore.get('sync:edge:token')).rejects.toThrow(
      'Secure store get failed for key "sync:edge:token"',
    );
    await expect(bridge.secureStore.del('sync:edge:token')).rejects.toThrow(
      'Secure store del failed for key "sync:edge:token"',
    );

    const setErr = await bridge.secureStore
      .set('sync:edge:token', secretValue)
      .catch((e: unknown) => e);
    expect(setErr).toBeInstanceOf(Error);
    expect((setErr as Error).message).toContain('Secure store set failed for key "sync:edge:token"');
  });

  it('returns null for missing secureStore key and succeeds on del', async () => {
    const native = createMockNative();
    const bridge = createCapacitorPlatformBridge({ platform: 'ios', native });

    await expect(bridge.secureStore.get('missing.key')).resolves.toBeNull();
    await expect(bridge.secureStore.del('missing.key')).resolves.toBeUndefined();
  });

  it('handles saveExport and pickImport including zip extraction and cancel', async () => {
    const zipped = zipVault([{ path: 'notes/hello.md', content: '# Hello' }]);
    const native = createMockNative({
      saveExportZip: vi.fn(async () => ({ saved: false })),
      pickImportFiles: vi
        .fn()
        .mockResolvedValueOnce({ files: null })
        .mockResolvedValueOnce({
          files: [
            { path: 'notes/direct.md', base64: bytesToBase64(new TextEncoder().encode('# Direct')) },
            { path: 'vault.zip', base64: bytesToBase64(zipped) },
          ],
        }),
    });
    const bridge = createCapacitorPlatformBridge({ platform: 'android', native });

    await expect(bridge.saveExport([], 'backup.zip')).resolves.toBe(false);
    await expect(bridge.pickImport({ directory: true })).resolves.toBeNull();
    expect(native.pickImportFiles).toHaveBeenCalledWith({ directory: true });

    await expect(bridge.pickImport()).resolves.toEqual([
      { path: 'notes/direct.md', content: '# Direct' },
      { path: 'notes/hello.md', content: '# Hello' },
    ]);
  });

  it('subscribes to quickCapture and inboxUpdated events and cleans up listeners', async () => {
    const removeQuick = vi.fn(async () => undefined);
    const removeInbox = vi.fn(async () => undefined);
    const handlers = new Map<string, (ev?: unknown) => void>();

    const native = createMockNative({
      addListener: vi.fn(async (eventName: string, cb: (ev?: unknown) => void) => {
        handlers.set(eventName, cb);
        return { remove: eventName === 'quickCapture' ? removeQuick : removeInbox };
      }) as PebbleNativePlugin['addListener'],
    });
    const bridge = createCapacitorPlatformBridge({ platform: 'ios', native });

    const onQuick = vi.fn();
    const onInbox = vi.fn();
    const stopQuick = bridge.registerQuickCapture?.(onQuick);
    const stopInbox = bridge.onInboxUpdated?.(onInbox);

    await Promise.resolve();

    handlers.get('quickCapture')?.({ text: 'capture me' });
    handlers.get('inboxUpdated')?.();
    expect(onQuick).toHaveBeenCalledWith('capture me');
    expect(onInbox).toHaveBeenCalledTimes(1);

    stopQuick?.();
    stopInbox?.();
    expect(removeQuick).toHaveBeenCalledTimes(1);
    expect(removeInbox).toHaveBeenCalledTimes(1);
  });

  it('forwards drainCaptureInbox and ackCaptureInbox to native plugin', async () => {
    const items = [
      {
        id: 'cap-1',
        text: 'buy milk',
        capturedAt: '2026-01-01T00:00:00.000Z',
        source: 'share' as const,
      },
    ];
    const native = createMockNative({
      peekCaptureInbox: vi.fn(async () => ({ items })),
    });
    const bridge = createCapacitorPlatformBridge({ platform: 'android', native });

    await expect(bridge.drainCaptureInbox?.()).resolves.toEqual(items);
    expect(native.peekCaptureInbox).toHaveBeenCalledTimes(1);

    await expect(bridge.ackCaptureInbox?.(['cap-1'])).resolves.toBeUndefined();
    expect(native.ackCaptureInbox).toHaveBeenCalledWith({ ids: ['cap-1'] });
  });

  it('forwards publishWidgetSnapshot including encrypted snapshots', async () => {
    const native = createMockNative();
    const bridge = createCapacitorPlatformBridge({ platform: 'ios', native });

    const plainSnapshot = {
      date: '2026-01-01',
      tasks: [{ text: 'Write tests', done: false }],
    };
    const encryptedSnapshot = {
      date: '2026-01-01',
      tasks: [],
      encrypted: true,
    };

    await bridge.publishWidgetSnapshot?.(plainSnapshot);
    await bridge.publishWidgetSnapshot?.(encryptedSnapshot);

    expect(native.publishWidgetSnapshot).toHaveBeenNthCalledWith(1, plainSnapshot);
    expect(native.publishWidgetSnapshot).toHaveBeenNthCalledWith(2, encryptedSnapshot);
  });

  it('forwards takePendingQuickCapture and distinguishes empty string from null', async () => {
    const native = createMockNative({
      takePendingQuickCapture: vi
        .fn()
        .mockResolvedValueOnce({ text: '' })
        .mockResolvedValueOnce({ text: null }),
    });
    const bridge = createCapacitorPlatformBridge({ platform: 'android', native });

    await expect(bridge.takePendingQuickCapture?.()).resolves.toBe('');
    await expect(bridge.takePendingQuickCapture?.()).resolves.toBeNull();
  });

  it('rejects pickImport above 5000 files, above 10 MiB per file, and above 50 MiB total', async () => {
    const tooManyFiles = Array.from({ length: 5001 }, (_, i) => ({
      path: `note-${i}.md`,
      base64: '',
    }));
    const overSingleLimitBase64 = bytesToBase64(new Uint8Array(10 * 1024 * 1024 + 1));
    const nineMibBase64 = bytesToBase64(new Uint8Array(9 * 1024 * 1024));
    const overTotalFiles = Array.from({ length: 6 }, (_, i) => ({
      path: `chunk-${i}.md`,
      base64: nineMibBase64,
    }));

    const native = createMockNative({
      pickImportFiles: vi
        .fn()
        .mockResolvedValueOnce({ files: tooManyFiles })
        .mockResolvedValueOnce({ files: [{ path: 'huge.md', base64: overSingleLimitBase64 }] })
        .mockResolvedValueOnce({ files: overTotalFiles }),
    });
    const bridge = createCapacitorPlatformBridge({ platform: 'android', native });

    await expect(bridge.pickImport()).rejects.toThrow('Import exceeds maximum file count (5000)');
    await expect(bridge.pickImport()).rejects.toThrow('Import file "huge.md" exceeds 10 MiB limit');
    await expect(bridge.pickImport()).rejects.toThrow('Import exceeds 50 MiB total limit');
  });

  it('removes quickCapture listener even if unsubscribed before addListener resolves', async () => {
    const removeQuick = vi.fn(async () => undefined);
    let resolveListener: ((handle: { remove: () => Promise<void> }) => void) | undefined;

    const native = createMockNative({
      addListener: vi.fn(
        () =>
          new Promise<{ remove: () => Promise<void> }>((resolve) => {
            resolveListener = resolve;
          }),
      ) as PebbleNativePlugin['addListener'],
    });
    const bridge = createCapacitorPlatformBridge({ platform: 'ios', native });

    const stopQuick = bridge.registerQuickCapture?.(vi.fn());
    stopQuick?.();

    resolveListener?.({ remove: removeQuick });
    await Promise.resolve();

    expect(removeQuick).toHaveBeenCalledTimes(1);
  });

  it('registers backButton listener and minimizeApp on android only', async () => {
    const removeBack = vi.fn(async () => undefined);
    let backListener: (() => void) | undefined;
    const app: CapacitorAppBackPlugin = {
      addListener: vi.fn(async (_eventName, cb) => {
        backListener = cb;
        return { remove: removeBack };
      }),
      minimizeApp: vi.fn(async () => undefined),
    };
    const native = createMockNative();

    const iosBridge = createCapacitorPlatformBridge({ platform: 'ios', native, app });
    expect(iosBridge.onBackButton).toBeUndefined();
    expect(iosBridge.leaveApp).toBeUndefined();

    const androidBridge = createCapacitorPlatformBridge({ platform: 'android', native, app });
    expect(androidBridge.onBackButton).toBeDefined();
    expect(androidBridge.leaveApp).toBeDefined();

    const handler = vi.fn(() => true);
    const stop = androidBridge.onBackButton?.(handler);
    await Promise.resolve();

    expect(app.addListener).toHaveBeenCalledWith('backButton', expect.any(Function));
    backListener?.();
    expect(handler).toHaveBeenCalledTimes(1);

    stop?.();
    expect(removeBack).toHaveBeenCalledTimes(1);

    androidBridge.leaveApp?.();
    expect(app.minimizeApp).toHaveBeenCalledTimes(1);
  });

  it('removes android backButton listener if unsubscribed before addListener resolves', async () => {
    const removeBack = vi.fn(async () => undefined);
    let resolveListener: ((handle: { remove: () => Promise<void> }) => void) | undefined;
    const app: CapacitorAppBackPlugin = {
      addListener: vi.fn(
        () =>
          new Promise<{ remove: () => Promise<void> }>((resolve) => {
            resolveListener = resolve;
          }),
      ),
      minimizeApp: vi.fn(async () => undefined),
    };
    const androidBridge = createCapacitorPlatformBridge({
      platform: 'android',
      native: createMockNative(),
      app,
    });

    const stop = androidBridge.onBackButton?.(vi.fn(() => true));
    stop?.();

    resolveListener?.({ remove: removeBack });
    await Promise.resolve();

    expect(removeBack).toHaveBeenCalledTimes(1);
  });
});
