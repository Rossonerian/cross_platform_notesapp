import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createNoteDoc, getBody, getRollover, setRolloverEntry } from '../src/crdt';
import { buildCarriedMarkdown, ROLLOVER_LOOKBACK_DAYS, rollover } from '../src/rollover';

const merge = (a: Y.Doc, b: Y.Doc): void => {
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
};

function makeDaily(date: string, body = ''): Y.Doc {
  const doc = createNoteDoc({
    kind: 'daily',
    createdAt: `${date}T08:00:00.000Z`,
    dailyDate: date,
  });
  if (body.length > 0) {
    doc.transact(() => {
      doc.getText('body').insert(0, body);
    });
  }
  return doc;
}

describe('rollover', () => {
  it('returns no-source when no prior dailies exist or only checked tasks exist', async () => {
    const store = new Map<string, Y.Doc>();
    const getDaily = async (date: string): Promise<Y.Doc | null> => store.get(date) ?? null;

    const todayEmpty = makeDaily('2026-04-10');
    expect(await rollover(todayEmpty, '2026-04-10', getDaily)).toEqual({ status: 'no-source' });

    store.set('2026-04-09', makeDaily('2026-04-09', '- [x] Done task\n- [X] Also done'));
    const todayCheckedOnly = makeDaily('2026-04-10');
    expect(await rollover(todayCheckedOnly, '2026-04-10', getDaily)).toEqual({
      status: 'no-source',
    });
  });

  it('selects most recent prior daily with unchecked tasks, skips empty days, and leaves source unchanged', async () => {
    const store = new Map<string, Y.Doc>();
    const sourceBody = '- [x] Completed\n- [ ] Carry me\n- [ ] Carry me too';
    const sourceDoc = makeDaily('2026-04-08', sourceBody);
    store.set('2026-04-08', sourceDoc);
    store.set('2026-04-09', makeDaily('2026-04-09', 'Just prose, no tasks'));

    const today = makeDaily('2026-04-10');
    const res = await rollover(today, '2026-04-10', async (d) => store.get(d) ?? null);

    expect(res).toEqual({ status: 'rolled', sourceDate: '2026-04-08' });
    expect(getRollover(today)).toEqual([
      { sourceDate: '2026-04-08', markdown: '- [ ] Carry me\n- [ ] Carry me too' },
    ]);
    expect(getBody(sourceDoc)).toBe(sourceBody);
  });

  it('returns already on repeated calls and keeps a single key', async () => {
    const store = new Map<string, Y.Doc>([['2026-04-09', makeDaily('2026-04-09', '- [ ] Task A')]]);
    const getDaily = async (d: string): Promise<Y.Doc | null> => store.get(d) ?? null;
    const today = makeDaily('2026-04-10');

    expect(await rollover(today, '2026-04-10', getDaily)).toEqual({
      status: 'rolled',
      sourceDate: '2026-04-09',
    });
    expect(await rollover(today, '2026-04-10', getDaily)).toEqual({ status: 'already' });
    expect(getRollover(today)).toHaveLength(1);
  });

  it('merges two offline docs that rolled over independently into one rollover key', async () => {
    const store = new Map<string, Y.Doc>([
      ['2026-04-09', makeDaily('2026-04-09', '- [ ] Shared task')],
    ]);
    const getDaily = async (d: string): Promise<Y.Doc | null> => store.get(d) ?? null;

    const todayA = makeDaily('2026-04-10');
    const todayB = makeDaily('2026-04-10');

    await rollover(todayA, '2026-04-10', getDaily);
    await rollover(todayB, '2026-04-10', getDaily);
    merge(todayA, todayB);

    expect(getRollover(todayA)).toEqual([
      { sourceDate: '2026-04-09', markdown: '- [ ] Shared task' },
    ]);
    expect(getRollover(todayB)).toEqual(getRollover(todayA));
  });

  it('does not write when doc already received a synced rollover', async () => {
    const store = new Map<string, Y.Doc>([['2026-04-09', makeDaily('2026-04-09', '- [ ] Task')]]);
    const getDaily = async (d: string): Promise<Y.Doc | null> => store.get(d) ?? null;

    const todayA = makeDaily('2026-04-10');
    const todayB = makeDaily('2026-04-10');
    await rollover(todayA, '2026-04-10', getDaily);
    merge(todayA, todayB);

    let updates = 0;
    todayB.on('update', () => {
      updates++;
    });

    const res = await rollover(todayB, '2026-04-10', getDaily);
    expect(res).toEqual({ status: 'already' });
    expect(updates).toBe(0);
  });

  it('preserves relative indentation normalised to min indent 0 and ignores fenced tasks', () => {
    const doc = makeDaily(
      '2026-04-09',
      [
        '  - [ ] Parent',
        '    - [ ] Child',
        '```md',
        '- [ ] Ignored in backtick fence',
        '```',
        '~~~',
        '- [ ] Ignored in tilde fence',
        '~~~',
        '  - [x] Done',
      ].join('\n'),
    );

    expect(buildCarriedMarkdown(doc)).toBe('- [ ] Parent\n  - [ ] Child');
  });

  it('respects 60-day default lookback and custom lookback parameter', async () => {
    expect(ROLLOVER_LOOKBACK_DAYS).toBe(60);

    const store60 = new Map<string, Y.Doc>([
      ['2026-02-09', makeDaily('2026-02-09', '- [ ] Exactly 60 days back')],
    ]);
    const today = makeDaily('2026-04-10');
    expect(await rollover(today, '2026-04-10', async (d) => store60.get(d) ?? null)).toEqual({
      status: 'rolled',
      sourceDate: '2026-02-09',
    });

    const store61 = new Map<string, Y.Doc>([
      ['2026-02-08', makeDaily('2026-02-08', '- [ ] 61 days back')],
    ]);
    const today2 = makeDaily('2026-04-10');
    expect(await rollover(today2, '2026-04-10', async (d) => store61.get(d) ?? null)).toEqual({
      status: 'no-source',
    });

    const todayCustom = makeDaily('2026-04-10');
    expect(
      await rollover(todayCustom, '2026-04-10', async (d) => store61.get(d) ?? null, 61),
    ).toEqual({
      status: 'rolled',
      sourceDate: '2026-02-08',
    });
  });

  it('carries forward unchecked tasks from source carried blocks before body tasks', async () => {
    const day1 = makeDaily('2026-04-08', '- [ ] From day 1');
    const day2 = makeDaily('2026-04-09');
    setRolloverEntry(day2, '2026-04-08', '- [ ] From day 1');
    day2.transact(() => {
      day2.getText('body').insert(0, '- [ ] From day 2');
    });

    const day2OnlyCarried = makeDaily('2026-04-09');
    setRolloverEntry(day2OnlyCarried, '2026-04-08', '- [ ] From day 1');

    const store = new Map<string, Y.Doc>([
      ['2026-04-08', day1],
      ['2026-04-09', day2OnlyCarried],
    ]);
    const day3 = makeDaily('2026-04-10');
    const res = await rollover(day3, '2026-04-10', async (d) => store.get(d) ?? null);

    expect(res).toEqual({ status: 'rolled', sourceDate: '2026-04-09' });
    expect(getRollover(day3)).toEqual([
      { sourceDate: '2026-04-09', markdown: '- [ ] From day 1' },
    ]);
    expect(buildCarriedMarkdown(day2)).toBe('- [ ] From day 1\n- [ ] From day 2');
  });
});
