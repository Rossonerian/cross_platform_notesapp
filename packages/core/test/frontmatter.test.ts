import { describe, expect, it } from 'vitest';
import {
  type Frontmatter,
  parseFrontmatter,
  serializeFrontmatter,
} from '../src/frontmatter';

describe('serializeFrontmatter', () => {
  it('serializes a full frontmatter object to the exact expected string', () => {
    const full: Frontmatter = {
      id: '11111111-1111-4111-8111-111111111111',
      kind: 'daily',
      dailyDate: '2026-12-13',
      tags: ['work', 'work/sub'],
      pinned: true,
      archived: false,
      accentColor: '#ff00aa',
      createdAt: '2026-12-13T10:00:00.000Z',
      updatedAt: '2026-12-13T12:00:00.000Z',
    };

    const expected =
      '---\n' +
      'id: "11111111-1111-4111-8111-111111111111"\n' +
      'kind: "daily"\n' +
      'dailyDate: "2026-12-13"\n' +
      'tags: ["work", "work/sub"]\n' +
      'pinned: true\n' +
      'archived: false\n' +
      'accentColor: "#ff00aa"\n' +
      'createdAt: "2026-12-13T10:00:00.000Z"\n' +
      'updatedAt: "2026-12-13T12:00:00.000Z"\n' +
      '---\n';

    expect(serializeFrontmatter(full)).toBe(expected);
  });

  it('omits undefined optional fields', () => {
    const minimal: Frontmatter = {
      id: '22222222-2222-4222-8222-222222222222',
      kind: 'note',
      tags: [],
      pinned: false,
      archived: false,
      createdAt: '2026-12-13T10:00:00.000Z',
      updatedAt: '2026-12-13T10:00:00.000Z',
    };

    const expected =
      '---\n' +
      'id: "22222222-2222-4222-8222-222222222222"\n' +
      'kind: "note"\n' +
      'tags: []\n' +
      'pinned: false\n' +
      'archived: false\n' +
      'createdAt: "2026-12-13T10:00:00.000Z"\n' +
      'updatedAt: "2026-12-13T10:00:00.000Z"\n' +
      '---\n';

    expect(serializeFrontmatter(minimal)).toBe(expected);
  });
});

describe('parseFrontmatter', () => {
  it('round-trips serialized frontmatter and preserves body byte-exact', () => {
    const fm: Frontmatter = {
      id: '33333333-3333-4333-8333-333333333333',
      kind: 'card',
      tags: ['a', 'b/c'],
      pinned: true,
      archived: false,
      accentColor: '#123456',
      createdAt: '2026-12-13T10:00:00.000Z',
      updatedAt: '2026-12-13T11:00:00.000Z',
    };
    const serialized = serializeFrontmatter(fm);
    const body = '\n\nLeading blank lines and no trailing newline';
    const parsed = parseFrontmatter(serialized + body);

    expect(parsed.data).toEqual(fm);
    expect(parsed.body).toBe(body);
    expect(serializeFrontmatter(parsed.data as Frontmatter)).toBe(serialized);
  });

  it('parses Obsidian-style frontmatter forms and ignores unknown keys', () => {
    const raw = [
      '---',
      "id: 'obsidian-1'",
      'kind: note',
      'tags: [a, "b/c"]',
      'pinned: true',
      'unknownKey: whatever',
      '---',
      'Body',
    ].join('\n');

    expect(parseFrontmatter(raw)).toEqual({
      data: {
        id: 'obsidian-1',
        kind: 'note',
        tags: ['a', 'b/c'],
        pinned: true,
      },
      body: 'Body',
    });

    const blockList = [
      '---',
      'tags:',
      '  - #alpha',
      '  - beta/gamma',
      '---',
      'Content',
    ].join('\n');
    expect(parseFrontmatter(blockList).data.tags).toEqual(['alpha', 'beta/gamma']);

    const commaTags = '---\ntags: a, #b\n---\nBody';
    expect(parseFrontmatter(commaTags).data.tags).toEqual(['a', 'b']);
  });

  it('tolerates CRLF line endings', () => {
    const crlf = '---\r\nid: "x"\r\npinned: false\r\n---\r\nHello';
    expect(parseFrontmatter(crlf)).toEqual({
      data: { id: 'x', pinned: false },
      body: 'Hello',
    });
  });

  it('treats missing or unterminated frontmatter as no frontmatter', () => {
    const plain = 'Just a note\nwith text';
    expect(parseFrontmatter(plain)).toEqual({ data: {}, body: plain });

    const unterminated = '---\nid: "abc"\nno closing delimiter';
    expect(parseFrontmatter(unterminated)).toEqual({
      data: {},
      body: unterminated,
    });
  });
});
