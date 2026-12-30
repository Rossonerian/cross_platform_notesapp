import { App as CapacitorApp } from '@capacitor/app';
import {
  Capacitor,
  SystemBars,
  SystemBarsStyle,
  type PluginListenerHandle,
} from '@capacitor/core';
import {
  base64ToBytes,
  bytesToBase64,
  unzipVault,
  zipVault,
  type VaultFile,
} from '@pebble/core';
import type { Platform, PlatformBridge } from '@pebble/ui';
import { PebbleNative, type PebbleNativePlugin } from './pebbleNative';

export type MobilePlatform = Extract<Platform, 'ios' | 'android'>;

export interface CapacitorAppBackPlugin {
  addListener(
    eventName: 'backButton',
    listenerFunc: () => void,
  ): Promise<PluginListenerHandle>;
  minimizeApp(): Promise<void>;
}

export interface CapacitorBridgeDeps {
  platform?: MobilePlatform;
  native?: PebbleNativePlugin;
  app?: CapacitorAppBackPlugin;
}

const SECURE_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_SECURE_VALUE_BYTES = 65_536;
const MAX_EXPORT_BYTES = 100 * 1024 * 1024;
const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024;
const MAX_IMPORT_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_IMPORT_FILES = 5_000;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function detectMobilePlatform(): MobilePlatform {
  return Capacitor.getPlatform() === 'ios' ? 'ios' : 'android';
}

function validateSecureKey(key: string): void {
  if (key.includes('\0') || !SECURE_KEY_RE.test(key)) {
    throw new Error('Invalid secure store key');
  }
}

function validateSecureValue(value: string): void {
  if (value.includes('\0')) {
    throw new Error('Invalid secure store value');
  }
  if (utf8Encoder.encode(value).byteLength > MAX_SECURE_VALUE_BYTES) {
    throw new Error('Secure store value exceeds 64 KiB limit');
  }
}

function sanitizeSecureError(op: string, key: string, err: unknown): Error {
  const detail = err instanceof Error ? err.message : 'unknown error';
  return new Error(`Secure store ${op} failed for key "${key}": ${detail}`);
}

function subscribeNativeEvent(
  addListener: () => Promise<PluginListenerHandle>,
): () => void {
  let disposed = false;
  let handle: PluginListenerHandle | null = null;

  void addListener().then(
    (h) => {
      if (disposed) {
        void h.remove();
      } else {
        handle = h;
      }
    },
    () => {
      // Listener registration failure is non-fatal
    },
  );

  return () => {
    disposed = true;
    if (handle !== null) {
      void handle.remove();
      handle = null;
    }
  };
}

export function createCapacitorPlatformBridge(deps?: CapacitorBridgeDeps): PlatformBridge {
  const platform = deps?.platform ?? detectMobilePlatform();
  const native = deps?.native ?? PebbleNative;
  const app = deps?.app ?? CapacitorApp;

  return {
    platform,
    capabilities: {
      windowMaterial: 'none',
      globalShortcut: false,
      tray: false,
      systemAccent: platform === 'android',
      shareTarget: true,
      widget: true,
      secureStore: true,
      nativeFs: true,
    },
    async getSystemAccentSeed() {
      if (platform !== 'android') {
        return null;
      }
      const res = await native.getSystemAccentSeed();
      return res.seed;
    },
    async setWindowMaterial(_material, mode) {
      // Phones have no window material, but the clock and battery icons must suit the app's mode,
      // which can differ from the phone's own.
      await SystemBars.setStyle({
        style: mode === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light,
      });
    },
    async saveExport(files, suggestedName) {
      const zipped = zipVault(files);
      if (zipped.byteLength > MAX_EXPORT_BYTES) {
        throw new Error('Export archive exceeds 100 MiB limit');
      }
      const { saved } = await native.saveExportZip({
        base64: bytesToBase64(zipped),
        suggestedName,
      });
      return saved;
    },
    async pickImport(opts) {
      const { files } = await native.pickImportFiles({
        directory: opts?.directory ?? false,
      });
      if (files === null) {
        return null;
      }
      if (files.length > MAX_IMPORT_FILES) {
        throw new Error(`Import exceeds maximum file count (${MAX_IMPORT_FILES})`);
      }

      const imported: VaultFile[] = [];
      let totalBytes = 0;

      for (const file of files) {
        const bytes = base64ToBytes(file.base64);
        if (bytes.byteLength > MAX_IMPORT_FILE_BYTES) {
          throw new Error(`Import file "${file.path}" exceeds 10 MiB limit`);
        }

        if (file.path.toLowerCase().endsWith('.zip')) {
          const unzipped = unzipVault(bytes);
          for (const entry of unzipped) {
            totalBytes += utf8Encoder.encode(entry.content).byteLength;
            if (totalBytes > MAX_IMPORT_TOTAL_BYTES) {
              throw new Error('Import exceeds 50 MiB total limit');
            }
            imported.push(entry);
            if (imported.length > MAX_IMPORT_FILES) {
              throw new Error(`Import exceeds maximum file count (${MAX_IMPORT_FILES})`);
            }
          }
        } else {
          totalBytes += bytes.byteLength;
          if (totalBytes > MAX_IMPORT_TOTAL_BYTES) {
            throw new Error('Import exceeds 50 MiB total limit');
          }
          imported.push({
            path: file.path,
            content: utf8Decoder.decode(bytes),
          });
          if (imported.length > MAX_IMPORT_FILES) {
            throw new Error(`Import exceeds maximum file count (${MAX_IMPORT_FILES})`);
          }
        }
      }

      return imported;
    },
    secureStore: {
      async get(key) {
        validateSecureKey(key);
        try {
          const res = await native.secureGet({ key });
          return res.value;
        } catch (err) {
          throw sanitizeSecureError('get', key, err);
        }
      },
      async set(key, value) {
        validateSecureKey(key);
        validateSecureValue(value);
        try {
          await native.secureSet({ key, value });
        } catch (err) {
          throw sanitizeSecureError('set', key, err);
        }
      },
      async del(key) {
        validateSecureKey(key);
        try {
          await native.secureDel({ key });
        } catch (err) {
          throw sanitizeSecureError('del', key, err);
        }
      },
    },
    async drainCaptureInbox() {
      const { items } = await native.peekCaptureInbox();
      return items;
    },
    async ackCaptureInbox(ids) {
      await native.ackCaptureInbox({ ids });
    },
    onInboxUpdated(cb) {
      return subscribeNativeEvent(() =>
        native.addListener('inboxUpdated', () => {
          cb();
        }),
      );
    },
    async publishWidgetSnapshot(snapshot) {
      await native.publishWidgetSnapshot(snapshot);
    },
    registerQuickCapture(cb) {
      return subscribeNativeEvent(() =>
        native.addListener('quickCapture', (ev) => {
          cb(ev.text);
        }),
      );
    },
    async takePendingQuickCapture() {
      const { text } = await native.takePendingQuickCapture();
      return text;
    },
    ...(platform === 'android'
      ? {
          onBackButton(handler: () => boolean) {
            return subscribeNativeEvent(() =>
              app.addListener('backButton', () => {
                handler();
              }),
            );
          },
          leaveApp() {
            void app.minimizeApp().catch(() => {
              // Ignore minimize errors
            });
          },
        }
      : {}),
  };
}
