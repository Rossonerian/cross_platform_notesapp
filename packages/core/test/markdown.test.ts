import { describe, expect, it } from 'vitest';
import {
  extractExcerpt,
  extractLinks,
  extractTags,
  extractTasks,
  extractTitle,
  toggleTaskAt,
} from '../src/markdown';

describe('extractTags', () => {
  it('lowercases, dedupes, and sorts tags including subtags', () => {
    expect(extractTags('#work #Work/Sub #work')).toEqual(['work', 'work/sub']);
  });

  it('excludes tags inside backtick and tilde fences and inline code', () => {
    const md = [
      'Outside #valid',
      'Inline `#ignored` and ``#also-ignored``',
      '```ts',
      '#in-backtick-fence',
      '```',
      '~~~',
      '#in-tilde-fence',
      '~~~',
      'After #after',
    ].join('\n');
    expect(extractTags(md)).toEqual(['after', 'valid']);
  });

  it('excludes headings, URL fragments, word-embedded hashes, and pure numbers', () => {
    const md = [
      '# Title',
      '## h',
      '##notag',
      'https://x.com/page#frag',
      'a#b',
      '#123',
    ].join('\n');
    expect(extractTags(md)).toEqual([]);
  });

  it('allows tags after parens, unicode, underscores/hyphens, and at line start', () => {
    const md = '(#paren) #café #a_b-c\n#start text';
    expect(extractTags(md)).toEqual(['a_b-c', 'café', 'paren', 'start']);
  });
});

describe('extractLinks', () => {
  it('extracts target from wiki-links, aliases, and headings, deduped in first-seen order', () => {
    const md = 'See [[A]], [[B|alias]], [[C#heading]], and [[A]] again.';
    expect(extractLinks(md)).toEqual(['A', 'B', 'C']);
  });

  it('ignores links inside code fences and inline code', () => {
    const md = [
      '[[Keep]]',
      '`[[InlineIgnored]]`',
      '```',
      '[[FenceIgnored]]',
      '```',
    ].join('\n');
    expect(extractLinks(md)).toEqual(['Keep']);
  });
});

describe('extractTasks', () => {
  it('extracts tasks with -, *, + markers, nesting, tabs, and exact offsets', () => {
    const md = [
      '- [ ] a',
      '* [x] b',
      '+ [X] c',
      '  - [ ] d',
      '\t- [ ] e',
      '```',
      '- [ ] fenced',
      '```',
    ].join('\n');

    const tasks = extractTasks(md);
    expect(tasks).toHaveLength(5);
    expect(tasks[0]).toMatchObject({ line: 0, indent: 0, checked: false, text: 'a', raw: '- [ ] a' });
    expect(tasks[1]).toMatchObject({ line: 1, indent: 0, checked: true, text: 'b', raw: '* [x] b' });
    expect(tasks[2]).toMatchObject({ line: 2, indent: 0, checked: true, text: 'c', raw: '+ [X] c' });
    expect(tasks[3]).toMatchObject({ line: 3, indent: 2, checked: false, text: 'd', raw: '  - [ ] d' });
    expect(tasks[4]).toMatchObject({ line: 4, indent: 4, checked: false, text: 'e', raw: '\t- [ ] e' });

    for (const t of tasks) {
      expect(md.slice(t.from, t.to)).toBe(t.raw);
    }
  });
});

describe('toggleTaskAt', () => {
  it('flips task state both ways and leaves non-task lines unchanged', () => {
    const md = 'Intro\n- [ ] first\n* [x] second';
    const toggled1 = toggleTaskAt(md, 1);
    expect(toggled1).toBe('Intro\n- [x] first\n* [x] second');
    const toggled2 = toggleTaskAt(toggled1, 2);
    expect(toggled2).toBe('Intro\n- [x] first\n* [ ] second');
    expect(toggleTaskAt(md, 0)).toBe(md);
    expect(toggleTaskAt(md, 99)).toBe(md);
  });

  it('extracts and toggles tasks on CRLF bodies without altering offsets or line endings', () => {
    const md = 'Intro\r\n- [ ] first\r\n* [x] second\r\n';
    const tasks = extractTasks(md);
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toMatchObject({ line: 1, checked: false, text: 'first', raw: '- [ ] first\r' });
    expect(tasks[1]).toMatchObject({ line: 2, checked: true, text: 'second', raw: '* [x] second\r' });
    for (const t of tasks) {
      expect(md.slice(t.from, t.to)).toBe(t.raw);
    }

    const toggled = toggleTaskAt(md, 1);
    expect(toggled).toBe('Intro\r\n- [x] first\r\n* [x] second\r\n');
    expect(toggleTaskAt(toggled, 2)).toBe('Intro\r\n- [x] first\r\n* [ ] second\r\n');
  });
});

describe('extractTitle', () => {
  it('picks the first H1 even if not on the first line', () => {
    const md = 'Some preamble\n# First Heading\n# Second Heading';
    expect(extractTitle(md)).toBe('First Heading');
  });

  it('falls back to first non-empty line with markdown markers stripped', () => {
    const md = '\n- **bold** item\nsecond line';
    expect(extractTitle(md)).toBe('bold item');
  });

  it('returns empty string for empty input and truncates to 120 chars', () => {
    expect(extractTitle('')).toBe('');
    expect(extractTitle('   \n  ')).toBe('');
    const long = `# ${'a'.repeat(150)}`;
    expect(extractTitle(long)).toHaveLength(120);
  });
});

describe('extractExcerpt', () => {
  it('leaves out callout codes such as [!tip]', () => {
    expect(extractExcerpt('# Title\n\n> [!tip] Stays here\n> [!note]\n> Second')).toBe(
      'Stays here Second',
    );
  });

  it('excludes title line, collapses whitespace, and respects max length', () => {
    const md = '# My Title\n\nFirst   paragraph\nwith **bold**   text.';
    expect(extractExcerpt(md, 200)).toBe('First paragraph with bold text.');
    expect(extractExcerpt(md, 15)).toBe('First paragraph');
  });
});
