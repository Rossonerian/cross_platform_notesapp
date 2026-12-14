import '@pebble/themes/fonts.css';
import '@pebble/themes/base.css';
import '@pebble/themes/packs/liquid-glass.css';
import '@pebble/themes/packs/material-you.css';
import '@pebble/themes/packs/pixel-art.css';
import '@pebble/themes/packs/vector-art.css';
import 'katex/dist/katex.min.css';
import './styles/app.css';

import { IndexedDbDocStore } from '@pebble/core';
import { applyTheme } from '@pebble/themes';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { createWebPlatformBridge } from './platform/web';
import { VaultProvider } from './vault/context';
import { VaultController } from './vault/controller';

applyTheme(document.documentElement, 'liquid-glass', 'light', '#6750a4');

const store = new IndexedDbDocStore();
const bridge = createWebPlatformBridge(store.kv);
const controller = new VaultController(store, bridge);

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Root element #root not found');
}

createRoot(rootEl).render(
  <StrictMode>
    <VaultProvider controller={controller}>
      <App bridge={bridge} kv={store.kv} />
    </VaultProvider>
  </StrictMode>,
);
