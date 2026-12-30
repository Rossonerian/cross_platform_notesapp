import {
  base64ToBytes as fromBase64,
  bytesToBase64 as toBase64,
  unzipVault,
  zipVault,
  type CaptureItem,
  type VaultFile,
} from '@pebble/core';
import type { Platform, PlatformBridge } from '@pebble/ui';
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { listen as tauriListen, type UnlistenFn } from '@tauri-apps/api/event';

export type DesktopPlatform = Extract<Platform, 'macos' | 'windows' | 'linux'>;

export type ImportedFileDto =
  | { type: 'Md'; path: string; content: string }
  | { type: 'Zip'; path: string; bytes_b64: string };

export interface GlobalShortcutInfo {
  current: string;
  defaultShortcut: string;
  wayland: boolean;
}

export interface TauriBridgeDeps {
  platform?: DesktopPlatform;
  invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  listen?: <T>(
    event: string,
    handler: (event: { payload: T }) => void,
  ) => Promise<UnlistenFn>;
}

export const DESKTOP_SHORTCUT_DEFAULTS: Record<DesktopPlatform, string> = {
  macos: 'Command+Option+N',
  windows: 'Control+Alt+N',
  linux: 'Control+Alt+N',
};

export function detectDesktopPlatform(): DesktopPlatform {
  const ua =
    typeof navigator !== 'undefined'
      ? `${navigator.platform} ${navigator.userAgent}`.toLowerCase()
      : '';
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('win')) return 'windows';
  return 'linux';
}

export function decodeImportedFiles(items: ImportedFileDto[]): VaultFile[] {
  const files: VaultFile[] = [];
  for (const item of items) {
    if (item.type === 'Md') {
      files.push({ path: item.path, content: item.content });
    } else if (item.type === 'Zip') {
      const bytes = fromBase64(item.bytes_b64);
      files.push(...unzipVault(bytes));
    }
  }
  return files;
}

function subscribeTauriEvent<T>(
  listenFn: NonNullable<TauriBridgeDeps['listen']>,
  event: string,
  handler: (payload: T) => void,
): () => void {
  let disposed = false;
  let unlisten: UnlistenFn | null = null;

  void listenFn<T>(event, (ev) => {
    if (!disposed) {
      handler(ev.payload);
    }
  }).then((fn) => {
    if (disposed) {
      fn();
    } else {
      unlisten = fn;
    }
  });

  return () => {
    disposed = true;
    if (unlisten !== null) {
      unlisten();
      unlisten = null;
    }
  };
}

export function createTauriPlatformBridge(deps?: TauriBridgeDeps): PlatformBridge {
  const platform = deps?.platform ?? detectDesktopPlatform();
  const invoke = deps?.invoke ?? tauriInvoke;
  const listen = deps?.listen ?? tauriListen;

  const windowMaterial =
    platform === 'macos' ? 'vibrancy' : platform === 'windows' ? 'mica' : 'none';

  return {
    platform,
    capabilities: {
      windowMaterial,
      globalShortcut: true,
      tray: true,
      systemAccent: platform === 'macos' || platform === 'windows',
      shareTarget: false,
      widget: false,
      secureStore: true,
      nativeFs: true,
    },
    async getSystemAccentSeed() {
      return invoke<string | null>('get_system_accent_seed');
    },
    async setWindowMaterial(material, mode) {
      await invoke<void>('set_window_material', { material, mode: mode ?? null });
    },
    async saveExport(files, suggestedName) {
      const zipped = zipVault(files);
      return invoke<boolean>('save_export_zip', {
        bytesB64: toBase64(zipped),
        suggestedName,
      });
    },
    async pickImport(opts) {
      const picked = await invoke<ImportedFileDto[] | null>('pick_import_files', {
        directory: opts?.directory ?? false,
      });
      if (picked === null) {
        return null;
      }
      return decodeImportedFiles(picked);
    },
    secureStore: {
      async get(key) {
        return invoke<string | null>('secure_get', { key });
      },
      async set(key, value) {
        await invoke<void>('secure_set', { key, value });
      },
      async del(key) {
        await invoke<void>('secure_del', { key });
      },
    },
    async drainCaptureInbox() {
      return invoke<CaptureItem[]>('peek_capture_inbox');
    },
    async ackCaptureInbox(ids) {
      await invoke<void>('ack_capture_inbox', { ids });
    },
    onInboxUpdated(cb) {
      return subscribeTauriEvent<void>(listen, 'pebble:inbox-updated', () => {
        cb();
      });
    },
    async publishWidgetSnapshot() {
      // Desktop widgets are not supported in v0.
    },
    registerQuickCapture(cb) {
      return subscribeTauriEvent<string | null>(listen, 'pebble:quick-capture', (payload) => {
        cb(payload ?? undefined);
      });
    },
    async takePendingQuickCapture() {
      return invoke<string | null>('take_pending_quick_capture');
    },
    async getGlobalShortcut() {
      return invoke<GlobalShortcutInfo>('get_global_shortcut');
    },
    async setGlobalShortcut(accel) {
      await invoke<void>('set_global_shortcut', { accel });
    },
  };
}
