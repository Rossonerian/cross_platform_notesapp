import { describe, expect, it } from 'vitest';
import { toRegistryEntry } from '../src/registry';
import type { NoteMeta } from '../src/types';

describe('registry', () => {
  const sampleMeta: NoteMeta = {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'note',
    title: 'Secret Project Plan',
    excerpt: 'Top secret excerpt',
    tags: ['work/secret', 'urgent'],
    links: ['Other Note'],
    pinned: true,
    archived: false,
    createdAt: '2026-04-19T00:00:00.000Z',
    updatedAt: '2026-04-19T01:00:00.000Z',
    deletedAt: null,
  };

  it('plaintext entry includes plainIndex with title, tags, pinned, archived', () => {
    const entry = toRegistryEntry(sampleMeta, false);
    expect(entry.plainIndex).toEqual({
      title: 'Secret Project Plan',
      tags: ['work/secret', 'urgent'],
      pinned: true,
      archived: false,
    });
  });

  it('encrypted entry has NO plainIndex key and leaks no title or tag strings', () => {
    const entry = toRegistryEntry(sampleMeta, true);
    expect('plainIndex' in entry).toBe(false);
    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain('Secret Project Plan');
    expect(serialized).not.toContain('work/secret');
    expect(serialized).not.toContain('urgent');
    expect(entry.id).toBe(sampleMeta.id);
    expect(entry.kind).toBe(sampleMeta.kind);
    expect(entry.deletedAt).toBeNull();
  });
});
