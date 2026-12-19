import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { CaptureItem } from '@pebble/core';

export interface PebbleNativePlugin {
  getSystemAccentSeed(): Promise<{ seed: string | null }>;
  secureGet(options: { key: string }): Promise<{ value: string | null }>;
  secureSet(options: { key: string; value: string }): Promise<void>;
  secureDel(options: { key: string }): Promise<void>;
  peekCaptureInbox(): Promise<{ items: CaptureItem[] }>;
  ackCaptureInbox(options: { ids: string[] }): Promise<void>;
  publishWidgetSnapshot(options: {
    date: string;
    tasks: Array<{ text: string; done: boolean }>;
    encrypted?: boolean;
  }): Promise<void>;
  takePendingQuickCapture(): Promise<{ text: string | null }>;
  saveExportZip(options: { base64: string; suggestedName: string }): Promise<{ saved: boolean }>;
  pickImportFiles(options?: {
    directory?: boolean;
  }): Promise<{ files: Array<{ path: string; base64: string }> | null }>;
  addListener(
    eventName: 'quickCapture',
    listenerFunc: (event: { text: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(eventName: 'inboxUpdated', listenerFunc: () => void): Promise<PluginListenerHandle>;
}

export const PebbleNative = registerPlugin<PebbleNativePlugin>('PebbleNative');
