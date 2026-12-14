import type { CaptureItem, VaultFile } from '@pebble/core';

export type Platform = 'web' | 'macos' | 'windows' | 'linux' | 'ios' | 'android';

export interface PlatformCapabilities {
  windowMaterial: 'vibrancy' | 'mica' | 'acrylic' | 'none';
  globalShortcut: boolean;
  tray: boolean;
  systemAccent: boolean;
  shareTarget: boolean;
  widget: boolean;
  secureStore: boolean;
  nativeFs: boolean;
}

export interface PlatformBridge {
  readonly platform: Platform;
  readonly capabilities: PlatformCapabilities;
  getSystemAccentSeed(): Promise<string | null>;
  setWindowMaterial(m: PlatformCapabilities['windowMaterial']): Promise<void>;
  saveExport(files: VaultFile[], suggestedName: string): Promise<void>;
  pickImport(opts?: { directory?: boolean }): Promise<VaultFile[] | null>;
  secureStore: {
    get(k: string): Promise<string | null>;
    set(k: string, v: string): Promise<void>;
    del(k: string): Promise<void>;
  };
  /** Items captured while the web UI was not running (share sheet, widget, tile, CLI). */
  drainCaptureInbox(): Promise<CaptureItem[]>;
  /** Small JSON (today's open tasks) for native widgets. No-op where unsupported. */
  publishWidgetSnapshot(snapshot: {
    date: string;
    tasks: Array<{ text: string; done: boolean }>;
  }): Promise<void>;
  registerQuickCapture?(cb: (initialText?: string) => void): () => void;
}
