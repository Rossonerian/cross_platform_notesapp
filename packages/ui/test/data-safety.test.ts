import { MemoryDocStore, createNoteDoc, encodeDoc, exportVault, newId } from '@pebble/core';
import { describe, expect, it } from 'vitest';
import { createWebPlatformBridge } from '../src/platform/web';
import { VaultController } from '../src/vault/controller';

const now = () => new Date('2026-12-21T09:00:00.000Z');

function open(store: MemoryDocStore): VaultController {
  return new VaultController(store, createWebPlatformBridge(store.kv), now);
}

const idle = () => new Promise((resolve) => setTimeout(resolve, 60));

describe('note safety', () => {
  it("adds another device's daily note instead of replacing this device's", async () => {
    const mac = open(new MemoryDocStore());
    await mac.init();
    await mac.appendQuickCapture('from mac');
    const macDoc = await mac.openNote(mac.getTodayNoteId());
    macDoc.getText('body').insert(0, 'typed on mac');
    const files = exportVault([{ id: mac.getTodayNoteId(), doc: macDoc }]);

    const phone = open(new MemoryDocStore());
    await phone.init();
    const body = (await phone.openNote(phone.getTodayNoteId())).getText('body');
    body.insert(0, 'typed on phone');

    await phone.importFiles(files);
    expect(body.toString()).toContain('typed on phone');
    expect(body.toString()).toContain('typed on mac');

    const once = body.toString();
    await phone.importFiles(files);
    expect(body.toString()).toBe(once);
    await mac.dispose();
    await phone.dispose();
  });

  it('does not duplicate unchanged daily lines when re-importing an older backup after edits', async () => {
    const vault = open(new MemoryDocStore());
    await vault.init();
    const todayId = vault.getTodayNoteId();
    const body = (await vault.openNote(todayId)).getText('body');
    body.insert(0, 'Morning note\nMeet Sam at 2pm\n- [ ] Buy milk');

    const backup = exportVault([{ id: todayId, doc: await vault.openNote(todayId) }]);

    // Edit a line and check off the task locally after the backup was taken.
    body.delete(0, body.length);
    body.insert(0, 'Morning note\nMeet Sam at 3pm\n- [x] Buy milk');

    await vault.importFiles(backup);
    const merged = body.toString();
    expect(merged).toBe(
      'Morning note\nMeet Sam at 3pm\n- [x] Buy milk\n\nMeet Sam at 2pm',
    );

    // Re-importing the same backup again changes nothing.
    await vault.importFiles(backup);
    expect(body.toString()).toBe(merged);
    await vault.dispose();
  });

  it('reports a failed save and clears the report after a retry', async () => {
    const store = new MemoryDocStore();
    const vault = open(store);
    await vault.init();
    const append = store.appendUpdate.bind(store);
    store.appendUpdate = async () => {
      throw new Error('disk full');
    };
    (await vault.openNote(vault.getTodayNoteId())).getText('body').insert(0, 'x');
    await expect(vault.flush()).rejects.toThrow('disk full');
    expect(vault.getSaveError()).toBe('disk full');
    store.appendUpdate = append;
    await vault.flush();
    expect(vault.getSaveError()).toBeNull();
    await vault.dispose();
  });

  it('shows and exports healthy notes when another note is unreadable', async () => {
    const store = new MemoryDocStore();
    const first = open(store);
    await first.init();
    await first.dispose();
    const good = newId();
    await store.appendUpdate('00000000-bad', new Uint8Array([255, 255, 255]));
    const healthy = createNoteDoc({
      kind: 'note',
      createdAt: now().toISOString(),
      body: '# Healthy',
    });
    await store.appendUpdate(good, encodeDoc(healthy));

    let exported = 0;
    const vault = new VaultController(
      store,
      {
        ...createWebPlatformBridge(store.kv),
        saveExport: async (files) => {
          exported = files.length;
          return true;
        },
      },
      now,
    );
    await vault.init();
    await idle();
    expect(vault.getIndex()[good]?.title).toBe('Healthy');
    const result = await vault.exportBackupZip();
    expect(result?.unreadable).toBe(1);
    expect(exported).toBeGreaterThan(0);
    await vault.dispose();
  });

  it('refreshes the board title when the app was killed before the index was saved', async () => {
    const store = new MemoryDocStore();
    const killed = open(store);
    await killed.init();
    const id = await killed.createNote('note', 'Old title');
    await killed.flush();
    const body = (await killed.openNote(id)).getText('body');
    body.delete(0, body.length);
    body.insert(0, '# New title');
    await new Promise((resolve) => setTimeout(resolve, 0));
    // No flush: the process dies here, inside the 500 ms debounce.
    const snapshot = new MemoryDocStore();
    for (const docId of await store.listDocIds()) {
      for (const update of await store.loadUpdates(docId)) {
        await snapshot.appendUpdate(docId, update);
      }
    }
    for (const key of ['vaultId', 'firstLaunchAt', 'seededOnce', 'metaIndex:v1', 'metaIndex:dirty']) {
      const value = await store.kv.get(key);
      if (value !== null) {
        await snapshot.kv.set(key, value);
      }
    }
    const restarted = open(snapshot);
    await restarted.init();
    await idle();
    expect(restarted.getIndex()[id]?.title).toBe('New title');
    await killed.dispose();
    await restarted.dispose();
  });
});
