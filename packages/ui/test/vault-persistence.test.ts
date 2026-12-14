import 'fake-indexeddb/auto';
import { IndexedDbDocStore } from '@pebble/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { createWebPlatformBridge } from '../src/platform/web';
import { VaultController } from '../src/vault/controller';

function resetDefaultDb(): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const req = globalThis.indexedDB.deleteDatabase('pebble');
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error('Failed to delete test database'));
    req.onblocked = () => resolve();
  });
}

describe('VaultController persistence across reload', () => {
  beforeEach(async () => {
    await resetDefaultDb();
  });

  it('persists Today note body and daily meta across controller reload', async () => {
    const storeA = new IndexedDbDocStore();
    const controllerA = new VaultController(storeA, createWebPlatformBridge(storeA.kv));
    await controllerA.init();

    const todayDocA = await controllerA.openNote(controllerA.getTodayNoteId());
    todayDocA.getText('body').insert(0, 'persist check');
    await controllerA.flush();
    await controllerA.dispose();

    const storeB = new IndexedDbDocStore();
    const controllerB = new VaultController(storeB, createWebPlatformBridge(storeB.kv));
    await controllerB.init();

    const todayDocB = await controllerB.openNote(controllerB.getTodayNoteId());
    expect(todayDocB.getText('body').toString()).toBe('persist check');
    expect(todayDocB.getMap('meta').get('kind')).toBe('daily');

    await controllerB.dispose();
  });

  it('persists created note body and meta across controller reload', async () => {
    const storeA = new IndexedDbDocStore();
    const controllerA = new VaultController(storeA, createWebPlatformBridge(storeA.kv));
    await controllerA.init();

    const noteId = await controllerA.createNote('note', 'Persistence Test');
    const noteDocA = await controllerA.openNote(noteId);
    const bodyA = noteDocA.getText('body');
    bodyA.insert(bodyA.length, 'edited body content');
    const expectedBody = bodyA.toString();

    await controllerA.flush();
    await controllerA.dispose();

    const storeB = new IndexedDbDocStore();
    const controllerB = new VaultController(storeB, createWebPlatformBridge(storeB.kv));
    await controllerB.init();

    const noteDocB = await controllerB.openNote(noteId);
    expect(noteDocB.getText('body').toString()).toBe(expectedBody);
    expect(noteDocB.getMap('meta').get('kind')).toBe('note');

    await controllerB.dispose();
  });
});
