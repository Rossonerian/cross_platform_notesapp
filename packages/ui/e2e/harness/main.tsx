import '@pebble/themes/fonts.css';
import '@pebble/themes/base.css';
import '@pebble/themes/packs/loose-sheets.css';
import '@pebble/themes/packs/liquid-glass.css';
import '@pebble/themes/packs/material-you.css';
import '@pebble/themes/packs/pixel-art.css';
import '@pebble/themes/packs/vector-art.css';
import '../../src/styles/app.css';

import { IndexedDbDocStore } from '@pebble/core';
import { mountPebbleApp } from '../../src/mount';
import type { PlatformBridge } from '../../src/platform/bridge';
import { createWebPlatformBridge } from '../../src/platform/web';

export interface TestShellApi {
  quickCapture: (text?: string) => void;
  back: () => boolean;
  leaveCount: number;
}

declare global {
  interface Window {
    __shell?: TestShellApi;
  }
}

let quickCaptureListener: ((initialText?: string) => void) | null = null;
let pendingQuickCapture: string | null = null;
let backButtonHandler: (() => boolean) | null = null;

const shellApi: TestShellApi = {
  quickCapture(text?: string) {
    if (quickCaptureListener !== null) {
      quickCaptureListener(text);
    } else {
      pendingQuickCapture = text ?? '';
    }
  },
  back() {
    if (backButtonHandler !== null) {
      return backButtonHandler();
    }
    return false;
  },
  leaveCount: 0,
};

window.__shell = shellApi;

const store = new IndexedDbDocStore();
const webBridge = createWebPlatformBridge(store.kv);

const bridge: PlatformBridge = {
  ...webBridge,
  registerQuickCapture(cb) {
    quickCaptureListener = cb;
    return () => {
      if (quickCaptureListener === cb) {
        quickCaptureListener = null;
      }
    };
  },
  async takePendingQuickCapture() {
    const next = pendingQuickCapture;
    pendingQuickCapture = null;
    return next;
  },
  onBackButton(handler) {
    backButtonHandler = handler;
    return () => {
      if (backButtonHandler === handler) {
        backButtonHandler = null;
      }
    };
  },
  leaveApp() {
    shellApi.leaveCount += 1;
  },
};

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

mountPebbleApp(rootEl, bridge, store);
