import { unzipVault, zipVault, type DocStore, type VaultFile } from '@pebble/core';
import type { PlatformBridge } from './bridge';

async function readPickedFiles(files: File[]): Promise<VaultFile[]> {
  const result: VaultFile[] = [];
  for (const file of files) {
    const lowerName = file.name.toLowerCase();
    if (lowerName.endsWith('.zip')) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      result.push(...unzipVault(bytes));
    } else if (lowerName.endsWith('.md')) {
      const path = file.webkitRelativePath || file.name;
      const content = await file.text();
      result.push({ path, content });
    }
  }
  return result;
}

export function createWebPlatformBridge(kv: DocStore['kv']): PlatformBridge {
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
    async getSystemAccentSeed() {
      return null;
    },
    async setWindowMaterial() {
      // No-op on web.
    },
    async saveExport(files, suggestedName) {
      const zipped = zipVault(files);
      const blob = new Blob([new Uint8Array(zipped)], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = suggestedName;
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      try {
        anchor.click();
      } finally {
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      }
      return true;
    },
    async pickImport(opts) {
      const input = document.createElement('input');
      input.type = 'file';
      input.style.display = 'none';

      if (opts?.directory) {
        input.webkitdirectory = true;
      } else {
        input.multiple = true;
        input.accept = '.md,.zip';
      }

      return new Promise<VaultFile[] | null>((resolve, reject) => {
        let settled = false;

        const cleanup = (): void => {
          input.removeEventListener('change', onChange);
          input.removeEventListener('cancel', onCancel);
          input.remove();
        };

        const onCancel = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(null);
        };

        const onChange = (): void => {
          if (settled) return;
          settled = true;
          const picked = input.files ? Array.from(input.files) : [];
          cleanup();
          if (picked.length === 0) {
            resolve(null);
            return;
          }
          void readPickedFiles(picked).then(resolve, reject);
        };

        input.addEventListener('change', onChange, { once: true });
        input.addEventListener('cancel', onCancel, { once: true });
        document.body.appendChild(input);
        input.click();
      });
    },
    secureStore: {
      async get(k) {
        const value = await kv.get(`sec:${k}`);
        return value === '' ? null : value;
      },
      async set(k, v) {
        await kv.set(`sec:${k}`, v);
      },
      async del(k) {
        await kv.set(`sec:${k}`, '');
      },
    },
    async drainCaptureInbox() {
      return [];
    },
    async publishWidgetSnapshot() {
      // No-op on web.
    },
  };
}
