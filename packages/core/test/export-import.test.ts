import { strToU8, zipSync } from 'fflate';
import { validate as uuidValidate, version as uuidVersion } from 'uuid';
import { describe, expect, it } from 'vitest';
import {
  createNoteDoc,
  deriveNoteMeta,
  getBody,
  getDocMeta,
  getRollover,
  setDocMeta,
  setRolloverEntry,
} from '../src/crdt';
import { exportVault, zipVault } from '../src/export';
import { dailyNoteId } from '../src/ids';
import { importVault, mergeDailyBody, unzipVault } from '../src/import';
import type { VaultFile } from '../src/types';

const VAULT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_VAULT_ID = '22222222-2222-4222-8222-222222222222';

function makeDaily(date: string, createdAt: string, body = '') {
  const doc = createNoteDoc({
    kind: 'daily',
    createdAt,
    dailyDate: date,
  });
  if (body.length > 0) {
    doc.transact(() => {
      doc.getText('body').insert(0, body);
    });
  }
  return doc;
}

describe('exportVault', () => {
  it('generates expected paths for daily, notes, cards, diacritics, empty titles, duplicates, and skips deleted', () => {
    const dailyDoc = makeDaily('2026-12-13', '2026-12-13T08:00:00.000Z', 'Today');
    const diacriticNote = createNoteDoc({
      kind: 'note',
      createdAt: '2026-12-13T09:00:00.000Z',
      body: '# Café Ünïcode!\n\nBody',
    });
    const emptyCard = createNoteDoc({
      kind: 'card',
      createdAt: '2026-12-13T10:00:00.000Z',
      body: '',
    });
    const dupOlder = createNoteDoc({
      kind: 'note',
      createdAt: '2026-12-13T11:00:00.000Z',
      body: '# Same Title\nFirst',
    });
    const dupSameTimeA = createNoteDoc({
      kind: 'note',
      createdAt: '2026-12-13T12:00:00.000Z',
      body: '# Same Title\nSecond by id',
    });
    const dupSameTimeB = createNoteDoc({
      kind: 'note',
      createdAt: '2026-12-13T12:00:00.000Z',
      body: '# Same Title\nThird by id',
    });
    const deletedNote = createNoteDoc({
      kind: 'note',
      createdAt: '2026-12-13T13:00:00.000Z',
      body: '# Deleted',
    });
    setDocMeta(deletedNote, { deletedAt: '2026-12-13T14:00:00.000Z' });

    const files = exportVault([
      { id: '00000000-0000-4000-8000-00000000000b', doc: dupSameTimeB },
      { id: '00000000-0000-4000-8000-000000000001', doc: dailyDoc },
      { id: '00000000-0000-4000-8000-000000000002', doc: diacriticNote },
      { id: '00000000-0000-4000-8000-000000000003', doc: emptyCard },
      { id: '00000000-0000-4000-8000-000000000004', doc: dupOlder },
      { id: '00000000-0000-4000-8000-00000000000a', doc: dupSameTimeA },
      { id: '00000000-0000-4000-8000-000000000005', doc: deletedNote },
    ]);

    const paths = files.map((f) => f.path);
    expect(paths).toEqual([
      'daily/2026/2026-12-13.md',
      'notes/cafe-unicode.md',
      'cards/untitled.md',
      'notes/same-title.md',
      'notes/same-title-2.md',
      'notes/same-title-3.md',
    ]);

    // Verify duplicate ordering by (createdAt, id)
    const dup2 = files.find((f) => f.path === 'notes/same-title-2.md');
    const dup3 = files.find((f) => f.path === 'notes/same-title-3.md');
    expect(dup2?.content).toContain('00000000-0000-4000-8000-00000000000a');
    expect(dup3?.content).toContain('00000000-0000-4000-8000-00000000000b');
  });

  it('includes carried sections + end marker before body, and omits marker when no carried blocks exist', () => {
    const dailyWithCarried = makeDaily('2026-12-13', '2026-12-13T08:00:00.000Z', '## Today\nWork');
    setRolloverEntry(dailyWithCarried, '2026-12-12', '- [ ] Carry 2');
    setRolloverEntry(dailyWithCarried, '2026-12-11', '- [ ] Carry 1');

    const plainNote = createNoteDoc({
      kind: 'note',
      createdAt: '2026-12-13T09:00:00.000Z',
      body: 'Plain body',
    });

    const files = exportVault([
      { id: dailyNoteId(VAULT_ID, '2026-12-13'), doc: dailyWithCarried },
      { id: '33333333-3333-4333-8333-333333333333', doc: plainNote },
    ]);

    const dailyFile = files[0];
    const noteFile = files[1];
    expect(dailyFile).toBeDefined();
    expect(noteFile).toBeDefined();

    expect(dailyFile?.content).toContain(
      '---\n' +
        '## Carried from 2026-12-11\n\n' +
        '- [ ] Carry 1\n\n' +
        '## Carried from 2026-12-12\n\n' +
        '- [ ] Carry 2\n\n' +
        '<!-- pebble:end-carried -->\n\n' +
        '## Today\nWork',
    );
    expect(noteFile?.content).not.toContain('<!-- pebble:end-carried -->');
  });

  it('deduplicates colliding daily export paths with -2/-3 suffixes and re-imports date from suffixed filenames', () => {
    const d1 = makeDaily('2026-12-13', '2026-12-13T08:00:00.000Z', 'First');
    const d2 = makeDaily('2026-12-13', '2026-12-13T09:00:00.000Z', 'Second');

    const exported = exportVault([
      { id: '00000000-0000-4000-8000-000000000001', doc: d1 },
      { id: '00000000-0000-4000-8000-000000000002', doc: d2 },
    ]);

    expect(exported.map((f) => f.path)).toEqual([
      'daily/2026/2026-12-13.md',
      'daily/2026/2026-12-13-2.md',
    ]);

    const imported = importVault(
      [{ path: 'daily/2026/2026-12-13-2.md', content: 'Plain suffixed daily' }],
      VAULT_ID,
    );
    expect(imported).toHaveLength(1);
    expect(imported[0]!.id).toBe(dailyNoteId(VAULT_ID, '2026-12-13'));
    expect(getDocMeta(imported[0]!.doc).kind).toBe('daily');
    expect(getDocMeta(imported[0]!.doc).dailyDate).toBe('2026-12-13');
  });
});

describe('round-trip export -> import -> export and zip -> unzip', () => {
  it('is byte-identical across export -> import -> export and zip -> unzip', () => {
    const dailyId = dailyNoteId(VAULT_ID, '2026-12-13');
    const dailyDoc = makeDaily(
      '2026-12-13',
      '2026-12-13T08:00:00.000Z',
      '## Heading\nDaily notes with #inline-tag',
    );
    setRolloverEntry(dailyDoc, '2026-12-11', '- [ ] Task from 11th #carried-tag');
    setRolloverEntry(dailyDoc, '2026-12-12', '- [ ] Task from 12th');
    setDocMeta(dailyDoc, { updatedAt: '2026-12-13T10:00:00.000Z' });

    const cardId = '44444444-4444-4444-8444-444444444444';
    const cardDoc = createNoteDoc({
      kind: 'card',
      createdAt: '2026-12-10T09:00:00.000Z',
      accentColor: '#ff5500',
      body: '# Card Title\nCard body',
    });
    setDocMeta(cardDoc, {
      pinned: true,
      archived: true,
      updatedAt: '2026-12-11T11:00:00.000Z',
    });

    const fmTagNoteId = '55555555-5555-4555-8555-555555555555';
    const fmTagNote = createNoteDoc({
      kind: 'note',
      createdAt: '2026-12-11T09:00:00.000Z',
      body: '# Frontmatter Tags Only\nNo hashtags in body.',
    });
    setDocMeta(fmTagNote, {
      fmTags: ['alpha', 'beta/gamma'],
      updatedAt: '2026-12-11T09:30:00.000Z',
    });

    const wsNoteId = '66666666-6666-4666-8666-666666666666';
    const wsNote = createNoteDoc({
      kind: 'note',
      createdAt: '2026-12-12T09:00:00.000Z',
      body: '# Unicode & Whitespace 🚀\nLine with trailing spaces   ',
    });
    setDocMeta(wsNote, { updatedAt: '2026-12-12T10:00:00.000Z' });

    const files1 = exportVault([
      { id: dailyId, doc: dailyDoc },
      { id: cardId, doc: cardDoc },
      { id: fmTagNoteId, doc: fmTagNote },
      { id: wsNoteId, doc: wsNote },
    ]);

    const imported = importVault(files1, VAULT_ID);
    expect(imported).toHaveLength(4);

    const importedDaily = imported.find((d) => d.id === dailyId);
    expect(importedDaily).toBeDefined();
    expect(getRollover(importedDaily!.doc)).toEqual([
      { sourceDate: '2026-12-11', markdown: '- [ ] Task from 11th #carried-tag' },
      { sourceDate: '2026-12-12', markdown: '- [ ] Task from 12th' },
    ]);
    expect(getBody(importedDaily!.doc)).toBe('## Heading\nDaily notes with #inline-tag');

    const files2 = exportVault(imported);
    expect(files2).toEqual(files1);

    const zipped = zipVault(files1);
    const unzipped = unzipVault(zipped);
    expect(unzipped).toEqual(files1);
  });
});

describe('importVault', () => {
  it('imports Obsidian folders, ignores daily id from another vault, and handles invalid ids and non-.md files', () => {
    const foreignDailyId = dailyNoteId(OTHER_VAULT_ID, '2026-01-03');
    const files: VaultFile[] = [
      {
        path: 'Daily/2026-01-02.md',
        content: 'Plain daily without frontmatter',
      },
      {
        path: 'Projects/x.md',
        content: '---\ntags: [a, b]\nid: not-a-valid-uuid\n---\nProject notes',
      },
      {
        path: 'vault/cards/notes/nested.md',
        content: 'Last folder segment is notes',
      },
      {
        path: 'Daily/2026-01-03.md',
        content: `---\nid: "${foreignDailyId}"\nkind: "daily"\ndailyDate: "2026-01-03"\n---\nForeign daily`,
      },
      {
        path: 'assets/diagram.png',
        content: 'binary-placeholder',
      },
    ];

    const docs = importVault(files, VAULT_ID);
    expect(docs).toHaveLength(4);

    const obsDaily = docs[0]!;
    expect(obsDaily.id).toBe(dailyNoteId(VAULT_ID, '2026-01-02'));
    expect(getDocMeta(obsDaily.doc).kind).toBe('daily');
    expect(getDocMeta(obsDaily.doc).dailyDate).toBe('2026-01-02');
    expect(getBody(obsDaily.doc)).toBe('Plain daily without frontmatter');

    const projectNote = docs[1]!;
    expect(uuidValidate(projectNote.id)).toBe(true);
    expect(uuidVersion(projectNote.id)).toBe(4);
    expect(getDocMeta(projectNote.doc).kind).toBe('note');
    expect(getDocMeta(projectNote.doc).fmTags).toEqual(['a', 'b']);
    expect(deriveNoteMeta(projectNote.doc, projectNote.id).tags).toEqual(['a', 'b']);

    const nestedNote = docs[2]!;
    expect(getDocMeta(nestedNote.doc).kind).toBe('note');

    const recomputedDaily = docs[3]!;
    expect(recomputedDaily.id).toBe(dailyNoteId(VAULT_ID, '2026-01-03'));
    expect(recomputedDaily.id).not.toBe(foreignDailyId);
  });

  it('treats leading "## Carried from " without end marker as ordinary body text', () => {
    const files: VaultFile[] = [
      {
        path: 'notes/manual.md',
        content: '## Carried from 2026-12-12\n\nJust a regular heading without marker',
      },
    ];

    const docs = importVault(files, VAULT_ID);
    expect(docs).toHaveLength(1);
    expect(getRollover(docs[0]!.doc)).toEqual([]);
    expect(getBody(docs[0]!.doc)).toBe(
      '## Carried from 2026-12-12\n\nJust a regular heading without marker',
    );
  });

  it('normalises CRLF to LF and strips one leading UTF-8 BOM before parsing', () => {
    const files: VaultFile[] = [
      {
        path: 'notes/crlf-bom.md',
        content:
          '\uFEFF---\r\nkind: "note"\r\ntags: [alpha]\r\n---\r\n' +
          '## Carried from 2026-12-12\r\n\r\n- [ ] task\r\n\r\n' +
          '<!-- pebble:end-carried -->\r\n\r\nLine 1\r\nLine 2',
      },
    ];

    const docs = importVault(files, VAULT_ID);
    expect(docs).toHaveLength(1);
    const doc = docs[0]!.doc;
    expect(getDocMeta(doc).fmTags).toEqual(['alpha']);
    expect(getRollover(doc)).toEqual([{ sourceDate: '2026-12-12', markdown: '- [ ] task' }]);
    expect(getBody(doc)).toBe('Line 1\nLine 2');
  });

  it('classifies non-date files in daily/ and dateless kind: daily frontmatter as note', () => {
    const files: VaultFile[] = [
      {
        path: 'daily/readme.md',
        content: 'Index inside daily folder',
      },
      {
        path: 'notes/dateless.md',
        content: '---\nkind: "daily"\n---\nDateless explicit daily',
      },
      {
        path: 'daily/with-fm-date.md',
        content: '---\ndailyDate: "2026-04-05"\n---\nDaily via frontmatter date',
      },
    ];

    const docs = importVault(files, VAULT_ID);
    expect(docs).toHaveLength(3);

    expect(getDocMeta(docs[0]!.doc).kind).toBe('note');
    expect(getDocMeta(docs[0]!.doc).dailyDate).toBeUndefined();

    expect(getDocMeta(docs[1]!.doc).kind).toBe('note');
    expect(getDocMeta(docs[1]!.doc).dailyDate).toBeUndefined();

    expect(docs[2]!.id).toBe(dailyNoteId(VAULT_ID, '2026-04-05'));
    expect(getDocMeta(docs[2]!.doc).kind).toBe('daily');
    expect(getDocMeta(docs[2]!.doc).dailyDate).toBe('2026-04-05');
  });

  it('deduplicates duplicate frontmatter ids for non-daily notes while keeping daily ids deterministic', () => {
    const sharedId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const files: VaultFile[] = [
      { path: 'notes/first.md', content: `---\nid: "${sharedId}"\n---\nFirst` },
      { path: 'notes/second.md', content: `---\nid: "${sharedId}"\n---\nSecond` },
      { path: 'daily/2026-05-06.md', content: 'Daily A' },
      { path: 'daily/2026-05-06-2.md', content: 'Daily B' },
    ];

    const docs = importVault(files, VAULT_ID);
    expect(docs).toHaveLength(4);
    expect(docs[0]!.id).toBe(sharedId);
    expect(docs[1]!.id).not.toBe(sharedId);
    expect(uuidValidate(docs[1]!.id)).toBe(true);
    expect(uuidVersion(docs[1]!.id)).toBe(4);

    const expectedDailyId = dailyNoteId(VAULT_ID, '2026-05-06');
    expect(docs[2]!.id).toBe(expectedDailyId);
    expect(docs[3]!.id).toBe(expectedDailyId);
  });
});

describe('unzipVault', () => {
  it('skips path traversal entries, __MACOSX, directories, and non-.md files', () => {
    const maliciousZip = zipSync({
      '../evil.md': strToU8('evil'),
      '/abs.md': strToU8('abs'),
      'notes/../../escape.md': strToU8('escape'),
      '__MACOSX/notes/._good.md': strToU8('resource fork'),
      'notes/': new Uint8Array(0),
      'notes/image.png': strToU8('png'),
      'notes/good.md': strToU8('# Good'),
    });

    const extracted = unzipVault(maliciousZip);
    expect(extracted).toEqual([{ path: 'notes/good.md', content: '# Good' }]);
  });

  it('throws when entry count exceeds 5,000', () => {
    const entries: Record<string, Uint8Array> = {};
    const payload = strToU8('a');
    for (let i = 0; i < 5_001; i++) {
      entries[`notes/n-${i}.md`] = payload;
    }
    const oversizedZip = zipSync(entries, { level: 0 });
    expect(() => unzipVault(oversizedZip)).toThrow(/entry count/i);
  });

  it('throws when uncompressed size exceeds 50 MiB', () => {
    const oversizedZip = zipSync(
      {
        'notes/big.md': new Uint8Array(50 * 1024 * 1024 + 1),
      },
      { level: 1 },
    );
    expect(() => unzipVault(oversizedZip)).toThrow(/uncompressed size/i);
  });

  it('allows filenames containing double dots while rejecting .. segments and absolute paths', () => {
    const zip = zipSync({
      'notes/wait...what.md': strToU8('ok'),
      'notes/../evil.md': strToU8('no'),
      'notes\\..\\evil2.md': strToU8('no'),
      '/abs.md': strToU8('no'),
    });

    expect(unzipVault(zip)).toEqual([{ path: 'notes/wait...what.md', content: 'ok' }]);
  });

  it('excludes skipped entries from the 50 MiB declared-size cap', () => {
    const zip = zipSync(
      {
        'assets/large.bin': new Uint8Array(50 * 1024 * 1024 + 1),
        'notes/small.md': strToU8('hi'),
      },
      { level: 1 },
    );

    expect(unzipVault(zip)).toEqual([{ path: 'notes/small.md', content: 'hi' }]);
  });
});

describe('mergeDailyBody', () => {
  it('returns local body unchanged when identical', () => {
    const body = 'Morning notes\n- [ ] Call Alex\nEvening wrap-up';
    expect(mergeDailyBody(body, body)).toBe(body);
  });

  it('returns local body unchanged when local extends incoming', () => {
    const local = 'Morning notes\n- [ ] Call Alex\nAdded later';
    const incoming = 'Morning notes\n- [ ] Call Alex';
    expect(mergeDailyBody(local, incoming)).toBe(local);
  });

  it('appends only missing lines when incoming extends local', () => {
    const local = 'Morning notes';
    const incoming = 'Morning notes\n- [ ] Call Alex\nEvening wrap-up';
    expect(mergeDailyBody(local, incoming)).toBe(
      'Morning notes\n\n- [ ] Call Alex\nEvening wrap-up',
    );
  });

  it('appends an edited line from backup once without duplicating unchanged lines', () => {
    const local = 'Morning notes\nMeet Sam at 3pm\nEvening wrap-up';
    const incoming = 'Morning notes\nMeet Sam at 2pm\nEvening wrap-up';
    expect(mergeDailyBody(local, incoming)).toBe(
      'Morning notes\nMeet Sam at 3pm\nEvening wrap-up\n\nMeet Sam at 2pm',
    );
  });

  it('compares trimmed lines as a multiset for repeated identical lines', () => {
    expect(mergeDailyBody('todo\ntodo', 'todo\ntodo\ntodo')).toBe('todo\ntodo\n\ntodo');
    expect(mergeDailyBody('todo\ntodo', 'todo')).toBe('todo\ntodo');
    expect(mergeDailyBody('  todo  ', 'todo\ntodo')).toBe('  todo  \n\ntodo');
  });

  it('treats checked and unchecked tasks as the same task and keeps local state', () => {
    expect(mergeDailyBody('- [x] Buy milk', '- [ ] Buy milk')).toBe('- [x] Buy milk');
    expect(mergeDailyBody('- [ ] Buy milk', '- [x] Buy milk')).toBe('- [ ] Buy milk');
    expect(mergeDailyBody('  - [X] Buy milk', '- [ ] Buy milk')).toBe('  - [X] Buy milk');
  });

  it('skips blank-only leftovers and makes a second merge a no-op', () => {
    expect(mergeDailyBody('Line 1', 'Line 1\n\n   \n')).toBe('Line 1');
    const first = mergeDailyBody('Line 1\nEdited', 'Line 1\nOriginal\n\nExtra');
    expect(first).toBe('Line 1\nEdited\n\nOriginal\n\nExtra');
    expect(mergeDailyBody(first, 'Line 1\nOriginal\n\nExtra')).toBe(first);
  });
});
