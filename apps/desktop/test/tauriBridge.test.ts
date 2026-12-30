import { bytesToBase64, zipVault } from '@pebble/core';
import { describe, expect, it, vi } from 'vitest';
import {
  DESKTOP_SHORTCUT_DEFAULTS,
  createTauriPlatformBridge,
  decodeImportedFiles,
  type ImportedFileDto,
} from '../src/tauriBridge';

describe('TauriPlatformBridge', () => {
  it('decodes tagged Md and Zip import DTOs via fromBase64 + unzipVault', () => {
    const zipped = zipVault([{ path: 'notes/from-zip.md', content: '# From Zip' }]);
    const dtos: ImportedFileDto[] = [
      { type: 'Md', path: 'notes/direct.md', content: '# Direct' },
      { type: 'Zip', path: 'backup.zip', bytes_b64: bytesToBase64(zipped) },
    ];

    expect(decodeImportedFiles(dtos)).toEqual([
      { path: 'notes/direct.md', content: '# Direct' },
      { path: 'notes/from-zip.md', content: '# From Zip' },
    ]);
  });

  it('fails closed in secureStore when Rust secure_* commands reject', async () => {
    const invoke = vi.fn(async (cmd: string) => {
      throw new Error(`Keychain unavailable for ${cmd}`);
    });
    const bridge = createTauriPlatformBridge({
      platform: 'macos',
      invoke: invoke as never,
    });

    await expect(bridge.secureStore.get('sync:edge:token')).rejects.toThrow(
      'Keychain unavailable for secure_get',
    );
    await expect(bridge.secureStore.set('sync:edge:token', 'secret')).rejects.toThrow(
      'Keychain unavailable for secure_set',
    );
    await expect(bridge.secureStore.del('sync:edge:token')).rejects.toThrow(
      'Keychain unavailable for secure_del',
    );
  });

  it('uses conflict-free desktop shortcut defaults and forwards shortcut IPC', async () => {
    expect(DESKTOP_SHORTCUT_DEFAULTS.macos).toBe('Command+Option+N');
    expect(DESKTOP_SHORTCUT_DEFAULTS.windows).toBe('Control+Alt+N');
    expect(DESKTOP_SHORTCUT_DEFAULTS.linux).toBe('Control+Alt+N');
    expect(Object.values(DESKTOP_SHORTCUT_DEFAULTS)).not.toContain('Command+Shift+N');
    expect(Object.values(DESKTOP_SHORTCUT_DEFAULTS)).not.toContain('Control+Shift+N');

    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'get_global_shortcut') {
        return {
          current: 'Command+Option+N',
          defaultShortcut: 'Command+Option+N',
          wayland: false,
        };
      }
      return undefined;
    });

    const bridge = createTauriPlatformBridge({
      platform: 'macos',
      invoke: invoke as never,
    });

    await expect(bridge.getGlobalShortcut?.()).resolves.toEqual({
      current: 'Command+Option+N',
      defaultShortcut: 'Command+Option+N',
      wayland: false,
    });

    await bridge.setGlobalShortcut?.('Command+Option+K');
    expect(invoke).toHaveBeenCalledWith('set_global_shortcut', { accel: 'Command+Option+K' });
  });

  it('propagates saveExport boolean and handles event subscriptions', async () => {
    const unlistenQuick = vi.fn();
    const unlistenInbox = vi.fn();
    const handlers = new Map<string, (ev: { payload: unknown }) => void>();

    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'save_export_zip') return false;
      return null;
    });
    const listen = vi.fn(async (event: string, cb: (ev: { payload: unknown }) => void) => {
      handlers.set(event, cb);
      return event === 'pebble:quick-capture' ? unlistenQuick : unlistenInbox;
    });

    const bridge = createTauriPlatformBridge({
      platform: 'linux',
      invoke: invoke as never,
      listen: listen as never,
    });

    await expect(bridge.saveExport([], 'backup.zip')).resolves.toBe(false);

    const onQuick = vi.fn();
    const onInbox = vi.fn();
    const stopQuick = bridge.registerQuickCapture?.(onQuick);
    const stopInbox = bridge.onInboxUpdated?.(onInbox);

    await Promise.resolve();

    handlers.get('pebble:quick-capture')?.({ payload: 'hello' });
    handlers.get('pebble:inbox-updated')?.({ payload: undefined });
    expect(onQuick).toHaveBeenCalledWith('hello');
    expect(onInbox).toHaveBeenCalledTimes(1);

    stopQuick?.();
    stopInbox?.();
    expect(unlistenQuick).toHaveBeenCalledTimes(1);
    expect(unlistenInbox).toHaveBeenCalledTimes(1);
  });

  it('forwards material and nullable mode in setWindowMaterial', async () => {
    const invoke = vi.fn(async () => undefined);
    const bridge = createTauriPlatformBridge({
      platform: 'macos',
      invoke: invoke as never,
    });

    await bridge.setWindowMaterial('vibrancy');
    expect(invoke).toHaveBeenNthCalledWith(1, 'set_window_material', {
      material: 'vibrancy',
      mode: null,
    });

    await bridge.setWindowMaterial('vibrancy', 'light');
    expect(invoke).toHaveBeenNthCalledWith(2, 'set_window_material', {
      material: 'vibrancy',
      mode: 'light',
    });

    await bridge.setWindowMaterial('none', 'dark');
    expect(invoke).toHaveBeenNthCalledWith(3, 'set_window_material', {
      material: 'none',
      mode: 'dark',
    });
  });
});
