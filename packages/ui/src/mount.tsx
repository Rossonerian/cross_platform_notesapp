import type { DocStore } from '@pebble/core';
import { applyTheme } from '@pebble/themes';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import type { PlatformBridge } from './platform/bridge';
import { VaultProvider } from './vault/context';
import { VaultController } from './vault/controller';

export function mountPebbleApp(
  rootEl: HTMLElement,
  bridge: PlatformBridge,
  store: DocStore,
): void {
  applyTheme(document.documentElement, 'loose-sheets', 'light', '#6750a4');
  document.documentElement.dataset.material = 'none';
  // index.html sets a first-paint color inline; left there, it would override every theme.
  document.documentElement.style.removeProperty('background-color');

  const controller = new VaultController(store, bridge);

  createRoot(rootEl).render(
    <StrictMode>
      <VaultProvider controller={controller}>
        <App bridge={bridge} kv={store.kv} />
      </VaultProvider>
    </StrictMode>,
  );
}
