import { describe, expect, it } from 'vitest';
import { DocRepo, MemoryDocStore } from '../src/index';

describe('MemoryDocStore', () => {
  it('appends updates, loads them in order, lists unique docIds, and supports kv', async () => {
    const store = new MemoryDocStore();
    const u1 = new Uint8Array([1, 2, 3]);
    const u2 = new Uint8Array([4, 5]);
    const u3 = new Uint8Array([6, 7, 8, 9]);

    await store.appendUpdate('doc-a', u1);
    await store.appendUpdate('doc-a', u2);
    await store.appendUpdate('doc-b', new Uint8Array([10]));
    await store.appendUpdate('doc-a', u3);

    const loadedA = await store.loadUpdates('doc-a');
    expect(loadedA).toHaveLength(3);
    expect(loadedA[0]).toEqual(u1);
    expect(loadedA[1]).toEqual(u2);
    expect(loadedA[2]).toEqual(u3);

    expect(await store.loadUpdates('missing')).toEqual([]);

    const ids = await store.listDocIds();
    expect(ids.sort()).toEqual(['doc-a', 'doc-b']);

    expect(await store.kv.get('missing-key')).toBeNull();
    await store.kv.set('theme', 'liquid-glass');
    expect(await store.kv.get('theme')).toBe('liquid-glass');
    await store.kv.set('theme', 'vector-art');
    expect(await store.kv.get('theme')).toBe('vector-art');
  });

  it('copies Uint8Arrays on write and read', async () => {
    const store = new MemoryDocStore();
    const input = new Uint8Array([1, 2, 3]);
    await store.appendUpdate('doc-1', input);
    input[0] = 99;

    const firstRead = await store.loadUpdates('doc-1');
    expect(firstRead[0]).toEqual(new Uint8Array([1, 2, 3]));
    if (firstRead[0]) {
      firstRead[0][1] = 88;
    }

    const secondRead = await store.loadUpdates('doc-1');
    expect(secondRead[0]).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('replaceWithSnapshot leaves exactly 1 row with the snapshot', async () => {
    const store = new MemoryDocStore();
    await store.appendUpdate('doc-1', new Uint8Array([1]));
    await store.appendUpdate('doc-1', new Uint8Array([2]));
    await store.appendUpdate('doc-2', new Uint8Array([3]));

    const snapshot = new Uint8Array([42, 43, 44]);
    await store.replaceWithSnapshot('doc-1', snapshot);

    const rows1 = await store.loadUpdates('doc-1');
    expect(rows1).toHaveLength(1);
    expect(rows1[0]).toEqual(snapshot);

    const rows2 = await store.loadUpdates('doc-2');
    expect(rows2).toHaveLength(1);
    expect(rows2[0]).toEqual(new Uint8Array([3]));
  });

  it('deleteDoc removes all persisted updates for a docId without affecting others', async () => {
    const store = new MemoryDocStore();
    await store.appendUpdate('doc-1', new Uint8Array([1]));
    await store.appendUpdate('doc-1', new Uint8Array([2]));
    await store.appendUpdate('doc-2', new Uint8Array([3]));

    await store.deleteDoc('doc-1');
    await store.deleteDoc('missing-doc');

    expect(await store.loadUpdates('doc-1')).toEqual([]);
    expect(await store.listDocIds()).toEqual(['doc-2']);
    expect(await store.loadUpdates('doc-2')).toEqual([new Uint8Array([3])]);
  });

  it('DocRepo persists edits across flush and reopen (kill-app simulation)', async () => {
    const store = new MemoryDocStore();
    const repo1 = new DocRepo(store);
    const doc1 = await repo1.open('note-1');
    doc1.getText('body').insert(0, 'Hello Pebble');
    await repo1.flush();
    repo1.close('note-1');

    const repo2 = new DocRepo(store);
    const doc2 = await repo2.open('note-1');
    expect(doc2.getText('body').toString()).toBe('Hello Pebble');
    repo2.close('note-1');
  });

  it('DocRepo does not re-persist updates applied with origin load', async () => {
    const store = new MemoryDocStore();
    const repo1 = new DocRepo(store);
    const doc1 = await repo1.open('note-1');
    doc1.getText('body').insert(0, 'alpha');
    doc1.getText('body').insert(5, ' beta');
    await repo1.flush();
    repo1.close('note-1');

    const rowsBefore = await store.loadUpdates('note-1');
    expect(rowsBefore.length).toBe(2);

    const repo2 = new DocRepo(store);
    await repo2.open('note-1');
    await repo2.flush();

    const rowsAfter = await store.loadUpdates('note-1');
    expect(rowsAfter.length).toBe(rowsBefore.length);
    repo2.close('note-1');
  });

  it('DocRepo.compact compacts >100 rows to 1 row and returns false when <=100 rows', async () => {
    const store = new MemoryDocStore();
    const repo = new DocRepo(store);

    const smallDoc = await repo.open('small-note');
    for (let i = 0; i < 100; i += 1) {
      smallDoc.getText('body').insert(i, 'a');
    }
    await repo.flush();
    expect(await repo.compact('small-note')).toBe(false);
    expect(await store.loadUpdates('small-note')).toHaveLength(100);

    const bigDoc = await repo.open('big-note');
    for (let i = 0; i < 150; i += 1) {
      bigDoc.getText('body').insert(i, String(i % 10));
    }
    const expectedText = bigDoc.getText('body').toString();
    await repo.flush();

    expect(await repo.compact('big-note')).toBe(true);
    expect(await store.loadUpdates('big-note')).toHaveLength(1);
    repo.close('big-note');

    const repo2 = new DocRepo(store);
    const reopened = await repo2.open('big-note');
    expect(reopened.getText('body').toString()).toBe(expectedText);

    repo.close('small-note');
    repo2.close('big-note');
  });

  it('DocRepo.open twice returns the same Y.Doc instance', async () => {
    const store = new MemoryDocStore();
    const repo = new DocRepo(store);
    const [d1, d2] = await Promise.all([repo.open('same-id'), repo.open('same-id')]);
    const d3 = await repo.open('same-id');

    expect(d1).toBe(d2);
    expect(d2).toBe(d3);
    repo.close('same-id');
  });
});

describe('DocRepo.compact race', () => {
  it('keeps an edit made while replaceWithSnapshot is running', async () => {
    const inner = new MemoryDocStore();
    let duringReplace: (() => void) | null = null;
    const store = {
      loadUpdates: (id: string) => inner.loadUpdates(id),
      appendUpdate: (id: string, u: Uint8Array) => inner.appendUpdate(id, u),
      deleteDoc: (id: string) => inner.deleteDoc(id),
      listDocIds: () => inner.listDocIds(),
      kv: inner.kv,
      replaceWithSnapshot: async (id: string, s: Uint8Array) => {
        duringReplace?.();
        await Promise.resolve();
        return inner.replaceWithSnapshot(id, s);
      },
    };
    const repo = new DocRepo(store, { compactAfter: 2 });
    const doc = await repo.open('n1');
    const text = doc.getText('body');
    for (let i = 0; i < 5; i++) text.insert(text.length, 'a');
    await repo.flush();
    duringReplace = () => text.insert(text.length, 'LATE');
    expect(await repo.compact('n1')).toBe(true);
    await repo.flush();

    const reopened = await new DocRepo(inner).open('n1');
    expect(reopened.getText('body').toString()).toBe('aaaaaLATE');
  });
});
