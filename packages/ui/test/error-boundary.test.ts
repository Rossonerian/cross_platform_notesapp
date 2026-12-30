import { MemoryDocStore, type VaultFile } from '@pebble/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import type { PlatformBridge } from '../src/platform/bridge';
import { VaultController } from '../src/vault/controller';

function makeBridge(saveExportImpl: (files: VaultFile[], name: string) => Promise<boolean>): PlatformBridge {
  return {
    platform: 'web',
    capabilities: {
      windowMaterial: 'none',
      globalShortcut: false,
      tray: false,
      systemAccent: false,
      shareTarget: false,
      widget: false,
      secureStore: false,
      nativeFs: false,
    },
    getSystemAccentSeed: async () => null,
    setWindowMaterial: async () => {},
    saveExport: saveExportImpl,
    pickImport: async () => null,
    secureStore: {
      get: async () => null,
      set: async () => {},
      del: async () => {},
    },
    drainCaptureInbox: async () => [],
    publishWidgetSnapshot: async () => {},
  };
}

function createBoundary(onExportBackup: () => Promise<boolean>): ErrorBoundary {
  const boundary = new ErrorBoundary({
    onExportBackup,
    children: createElement('div', null, 'App'),
  });
  boundary.setState = ((partial: unknown) => {
    const patch =
      typeof partial === 'function'
        ? (partial as (s: typeof boundary.state, p: typeof boundary.props) => Partial<typeof boundary.state>)(
            boundary.state,
            boundary.props,
          )
        : (partial as Partial<typeof boundary.state>);
    boundary.state = { ...boundary.state, ...patch };
  }) as typeof boundary.setState;
  return boundary;
}

describe('ErrorBoundary', () => {
  it('renders fallback alert UI on error and logs via console.error', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const boundary = createBoundary(async () => true);
      expect(renderToStaticMarkup(boundary.render())).toBe('<div>App</div>');

      boundary.state = ErrorBoundary.getDerivedStateFromError();
      boundary.componentDidCatch(new Error('boom'), { componentStack: '\n  in App' });

      expect(errorSpy).toHaveBeenCalledTimes(1);
      const html = renderToStaticMarkup(boundary.render());
      expect(html).toContain('role="alert"');
      expect(html).toContain('class="view-container"');
      expect(html).toContain('Something went wrong');
      expect(html).toContain('Your notes are saved on this device.');
      expect(html).toContain('Reload');
      expect(html).toContain('Export backup');
      expect(html).toContain('class="btn');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('prevents double clicks and shows inline status for export outcomes', async () => {
    let resolveExport!: (value: boolean) => void;
    const onExportBackup = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveExport = resolve;
        }),
    );

    const boundary = createBoundary(onExportBackup);
    boundary.state = ErrorBoundary.getDerivedStateFromError();

    const first = boundary.handleExport();
    const second = boundary.handleExport();
    expect(onExportBackup).toHaveBeenCalledTimes(1);
    expect(boundary.state.exporting).toBe(true);

    resolveExport(true);
    await Promise.all([first, second]);

    expect(boundary.state.exporting).toBe(false);
    const successHtml = renderToStaticMarkup(boundary.render());
    expect(successHtml).toContain('role="status"');
    expect(successHtml).toContain('Backup exported.');

    const cancelledBoundary = createBoundary(async () => false);
    cancelledBoundary.state = ErrorBoundary.getDerivedStateFromError();
    await cancelledBoundary.handleExport();
    expect(cancelledBoundary.state.exportStatus).toBeNull();

    const failingBoundary = createBoundary(async () => {
      throw new Error('disk full');
    });
    failingBoundary.state = ErrorBoundary.getDerivedStateFromError();
    await failingBoundary.handleExport();
    const failHtml = renderToStaticMarkup(failingBoundary.render());
    expect(failHtml).toContain('role="status"');
    expect(failHtml).toContain('Could not export the backup.');
  });

  it('exports via VaultController without recording lastBackupAt when cancelled', async () => {
    const store = new MemoryDocStore();
    let allowSave = false;
    const bridge = makeBridge(async () => allowSave);
    const controller = new VaultController(store, bridge);
    await controller.init();

    const exportBackup = async (): Promise<boolean> => {
      const result = await controller.exportBackupZip();
      return result !== null;
    };

    expect(await exportBackup()).toBe(false);
    expect(controller.getLastBackupAt()).toBeNull();

    allowSave = true;
    expect(await exportBackup()).toBe(true);
    expect(controller.getLastBackupAt()).not.toBeNull();
  });
});
