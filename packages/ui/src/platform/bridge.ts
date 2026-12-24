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
  setWindowMaterial(
    m: PlatformCapabilities['windowMaterial'],
    mode?: 'light' | 'dark',
  ): Promise<void>;
  saveExport(files: VaultFile[], suggestedName: string): Promise<boolean>;
  pickImport(opts?: { directory?: boolean }): Promise<VaultFile[] | null>;
  secureStore: {
    get(k: string): Promise<string | null>;
    set(k: string, v: string): Promise<void>;
    del(k: string): Promise<void>;
  };
  /** Items captured while the web UI was not running (share sheet, widget, tile, CLI). */
  drainCaptureInbox(): Promise<CaptureItem[]>;
  ackCaptureInbox?(ids: string[]): Promise<void>;
  onInboxUpdated?(cb: () => void): () => void;
  /** Small JSON (today's open tasks) for native widgets. No-op where unsupported. */
  publishWidgetSnapshot(snapshot: {
    date: string;
    tasks: Array<{ text: string; done: boolean }>;
    encrypted?: boolean;
  }): Promise<void>;
  registerQuickCapture?(cb: (initialText?: string) => void): () => void;
  takePendingQuickCapture?(): Promise<string | null>;
  getGlobalShortcut?(): Promise<{ current: string; defaultShortcut: string; wayland: boolean }>;
  setGlobalShortcut?(accel: string): Promise<void>;
  onBackButton?(handler: () => boolean): () => void;
  leaveApp?(): void;
}
