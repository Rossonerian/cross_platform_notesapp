import { MemoryDocStore, dailyNoteId, setRolloverEntry, type CaptureItem } from '@pebble/core';
import { describe, expect, it, vi } from 'vitest';
import type { PlatformBridge } from '../src/platform/bridge';
import { VaultController } from '../src/vault/controller';

function createTestBridge(
  overrides?: Partial<PlatformBridge>,
): {
  bridge: PlatformBridge;
  snapshots: Array<{ date: string; tasks: Array<{ text: string; done: boolean }>; encrypted?: boolean }>;
} {
  const snapshots: Array<{
    date: string;
    tasks: Array<{ text: string; done: boolean }>;
    encrypted?: boolean;
  }> = [];

  const bridge: PlatformBridge = {
    platform: 'ios',
    capabilities: {
      windowMaterial: 'none',
      globalShortcut: false,
      tray: false,
      systemAccent: false,
      shareTarget: true,
      widget: true,
      secureStore: true,
      nativeFs: true,
    },
    getSystemAccentSeed: async () => null,
    setWindowMaterial: async () => undefined,
    saveExport: async () => true,
    pickImport: async () => null,
    secureStore: {
      get: async () => null,
      set: async () => undefined,
      del: async () => undefined,
    },
    drainCaptureInbox: async () => [],
    ackCaptureInbox: async () => undefined,
    publishWidgetSnapshot: async (snapshot) => {
      snapshots.push(snapshot);
    },
    ...overrides,
  };

  return { bridge, snapshots };
}

describe('VaultController widget snapshot publishing', () => {
  it('publishes rollover + body tasks for today in order and updates on edits', async () => {
    const store = new MemoryDocStore();
    const { bridge, snapshots } = createTestBridge();
    const fixedNow = () => new Date('2026-12-20T10:00:00.000Z');
    const controller = new VaultController(store, bridge, fixedNow);

    await controller.init();
    const todayId = controller.getTodayNoteId();
    const todayDoc = await controller.openNote(todayId);

    setRolloverEntry(todayDoc, '2026-12-19', '- [ ] Carried task\n- [x] Done carried');
    todayDoc.getText('body').insert(0, '- [ ] Body task\n- [x] Done body');
    await controller.flush();

    const last = snapshots[snapshots.length - 1];
    expect(last).toEqual({
      date: controller.getTodayDate(),
      tasks: [
        { text: 'Carried task', done: false },
        { text: 'Done carried', done: true },
        { text: 'Body task', done: false },
        { text: 'Done body', done: true },
      ],
    });

    await controller.dispose();
  });

  it('redacts tasks and sets encrypted: true when E2EE is enabled', async () => {
    const store = new MemoryDocStore();
    const { bridge, snapshots } = createTestBridge();
    const controller = new VaultController(store, bridge);

    await controller.init();
    const todayDoc = await controller.openNote(controller.getTodayNoteId());
    todayDoc.getText('body').insert(0, '- [ ] Secret task');

    await controller.enableE2ee('correct-horse-battery-staple');

    const last = snapshots[snapshots.length - 1];
    expect(last).toEqual({
      date: controller.getTodayDate(),
      tasks: [],
      encrypted: true,
    });

    await controller.dispose();
  });

  it('updates widget after drainInbox and stays non-fatal when publishWidgetSnapshot rejects', async () => {
    const store = new MemoryDocStore();
    const items: CaptureItem[] = [
      {
        id: 'cap-1',
        text: '- [ ] Captured task',
        capturedAt: '2026-12-20T10:05:00.000Z',
        source: 'share',
      },
    ];
    let shouldFail = false;
    const snapshots: Array<{ date: string; tasks: Array<{ text: string; done: boolean }> }> = [];

    const { bridge } = createTestBridge({
      drainCaptureInbox: vi.fn(async () => (items.length > 0 ? [...items] : [])),
      ackCaptureInbox: vi.fn(async (ids) => {
        for (const id of ids) {
          const idx = items.findIndex((i) => i.id === id);
          if (idx >= 0) items.splice(idx, 1);
        }
      }),
      publishWidgetSnapshot: vi.fn(async (snapshot) => {
        if (shouldFail) {
          throw new Error('Widget storage unavailable');
        }
        snapshots.push(snapshot);
      }),
    });

    const fixedNow = () => new Date('2026-12-20T10:00:00.000Z');
    const controller = new VaultController(store, bridge, fixedNow);
    await controller.init();

    const last = snapshots[snapshots.length - 1];
    expect(last?.tasks.some((t) => t.text === 'Captured task')).toBe(true);

    shouldFail = true;
    const yesterdayId = dailyNoteId(controller.getVaultId(), '2026-12-19');
    expect(yesterdayId).toBeTruthy();
    await expect(controller.flush()).resolves.toBeUndefined();
    await expect(controller.runRolloverForToday()).resolves.toBeDefined();

    await controller.dispose();
  });
});
