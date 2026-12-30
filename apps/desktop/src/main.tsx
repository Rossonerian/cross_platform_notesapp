import '@pebble/themes/fonts.css';
import '@pebble/themes/base.css';
import '@pebble/themes/packs/loose-sheets.css';
import '@pebble/themes/packs/liquid-glass.css';
import '@pebble/themes/packs/material-you.css';
import '@pebble/themes/packs/pixel-art.css';
import '@pebble/themes/packs/vector-art.css';
import '@pebble/ui/styles/app.css';

import { IndexedDbDocStore } from '@pebble/core';
import { mountPebbleApp } from '@pebble/ui';
import { createTauriPlatformBridge } from './tauriBridge';

const store = new IndexedDbDocStore();
const bridge = createTauriPlatformBridge();

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

mountPebbleApp(rootEl, bridge, store);
