import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  applyUpdate,
  createNoteDoc,
  deriveNoteMeta,
  encodeDoc,
  getBody,
  getDocMeta,
  getRollover,
  mergeUpdates,
  setDocMeta,
  setRolloverEntry,
  toggleCarriedTask,
} from '../src/crdt';

const merge = (a: Y.Doc, b: Y.Doc): void => {
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
};

describe('crdt', () => {
  it('createNoteDoc("card") sets body and default meta', () => {
    const doc = createNoteDoc({
      kind: 'card',
      createdAt: '2026-04-01T10:00:00.000Z',
      body: 'Hello card #tag',
    });

    expect(getBody(doc)).toBe('Hello card #tag');
    expect(getDocMeta(doc)).toEqual({
      kind: 'card',
      pinned: false,
      archived: false,
      createdAt: '2026-04-01T10:00:00.000Z',
      updatedAt: '2026-04-01T10:00:00.000Z',
      deletedAt: null,
      seed: false,
      fmTags: [],
    });
  });

  it('createNoteDoc("daily") throws if body is given and merges with empty body', () => {
    expect(() =>
      createNoteDoc({
        kind: 'daily',
        createdAt: '2026-04-01T08:00:00.000Z',
        dailyDate: '2026-04-01',
        body: 'Should throw',
      }),
    ).toThrow();

    const docA = createNoteDoc({
      kind: 'daily',
      createdAt: '2026-04-01T08:00:00.000Z',
      dailyDate: '2026-04-01',
    });
    const docB = createNoteDoc({
      kind: 'daily',
      createdAt: '2026-04-01T08:05:00.000Z',
      dailyDate: '2026-04-01',
    });

    merge(docA, docB);

    expect(getBody(docA)).toBe('');
    expect(getBody(docB)).toBe('');
  });

  it('setDocMeta syncs pin, archive, and delete across merged docs', () => {
    const docA = createNoteDoc({
      kind: 'note',
      createdAt: '2026-04-01T10:00:00.000Z',
      body: 'Shared note',
    });
    const docB = new Y.Doc();
    applyUpdate(docB, encodeDoc(docA));

    setDocMeta(docA, { pinned: true, deletedAt: '2026-04-02T12:00:00.000Z' });
    setDocMeta(docB, { archived: true });

    merge(docA, docB);

    const metaA = getDocMeta(docA);
    const metaB = getDocMeta(docB);
    expect(metaA.pinned).toBe(true);
    expect(metaA.archived).toBe(true);
    expect(metaA.deletedAt).toBe('2026-04-02T12:00:00.000Z');
    expect(metaB).toEqual(metaA);
  });

  it('deriveNoteMeta extracts title, excerpt, links, and sorted union of body, carried, and fmTags', () => {
    const doc = createNoteDoc({
      kind: 'note',
      createdAt: '2026-04-01T10:00:00.000Z',
      body: '# Project Plan\nReview [[Spec]] and #work/alpha.',
    });
    setDocMeta(doc, { fmTags: ['imported', 'zebra'] });
    setRolloverEntry(doc, '2026-03-31', '- [ ] Follow up #carried-tag');

    const derived = deriveNoteMeta(doc, 'note-1');
    expect(derived.id).toBe('note-1');
    expect(derived.title).toBe('Project Plan');
    expect(derived.excerpt).toBe('Review Spec and #work/alpha.');
    expect(derived.links).toEqual(['Spec']);
    expect(derived.tags).toEqual(['carried-tag', 'imported', 'work/alpha', 'zebra']);
  });

  it('toggleCarriedTask flips the target line in the rollover entry', () => {
    const doc = createNoteDoc({
      kind: 'daily',
      createdAt: '2026-04-02T08:00:00.000Z',
      dailyDate: '2026-04-02',
    });
    setRolloverEntry(doc, '2026-04-01', '- [ ] First\n- [ ] Second');

    toggleCarriedTask(doc, '2026-04-01', 1);

    expect(getRollover(doc)).toEqual([
      { sourceDate: '2026-04-01', markdown: '- [ ] First\n- [x] Second' },
    ]);

    toggleCarriedTask(doc, '2026-04-01', 1);
    expect(getRollover(doc)).toEqual([
      { sourceDate: '2026-04-01', markdown: '- [ ] First\n- [ ] Second' },
    ]);
  });

  it('mergeUpdates combines multiple binary updates idempotently', () => {
    const docA = createNoteDoc({
      kind: 'card',
      createdAt: '2026-04-01T10:00:00.000Z',
      body: 'Base',
    });
    const u1 = encodeDoc(docA);
    setDocMeta(docA, { pinned: true });
    const u2 = encodeDoc(docA);

    const merged = mergeUpdates([u1, u2]);
    const docB = new Y.Doc();
    applyUpdate(docB, merged);

    expect(getBody(docB)).toBe('Base');
    expect(getDocMeta(docB).pinned).toBe(true);
  });
});
