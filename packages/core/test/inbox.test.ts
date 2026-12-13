import { describe, expect, it } from 'vitest';
import { createNoteDoc, getBody } from '../src/crdt';
import { drainCapturesInto } from '../src/inbox';
import type { CaptureItem } from '../src/types';

describe('inbox', () => {
  it('drains items in capturedAt order separated by double newline and records ids in captures map', () => {
    const today = createNoteDoc({
      kind: 'daily',
      createdAt: '2026-04-10T08:00:00.000Z',
      dailyDate: '2026-04-10',
    });

    const items: CaptureItem[] = [
      {
        id: 'cap-2',
        text: 'Second capture',
        capturedAt: '2026-04-10T09:05:00.000Z',
        source: 'widget',
      },
      {
        id: 'cap-1',
        text: 'First capture',
        capturedAt: '2026-04-10T09:00:00.000Z',
        source: 'share',
      },
    ];

    const result = drainCapturesInto(today, items);

    expect(result).toEqual({ applied: ['cap-1', 'cap-2'], skipped: [] });
    expect(getBody(today)).toBe('First capture\n\nSecond capture');
    expect(today.getMap('captures').get('cap-1')).toBe('2026-04-10T09:00:00.000Z');
    expect(today.getMap('captures').get('cap-2')).toBe('2026-04-10T09:05:00.000Z');
  });

  it('is idempotent on repeated drains and only applies new ids on partially overlapping batches', () => {
    const today = createNoteDoc({
      kind: 'daily',
      createdAt: '2026-04-10T08:00:00.000Z',
      dailyDate: '2026-04-10',
    });

    const firstBatch: CaptureItem[] = [
      {
        id: 'cap-1',
        text: 'Alpha',
        capturedAt: '2026-04-10T09:00:00.000Z',
        source: 'cli',
      },
      {
        id: 'cap-2',
        text: 'Beta',
        capturedAt: '2026-04-10T09:01:00.000Z',
        source: 'cli',
      },
    ];

    drainCapturesInto(today, firstBatch);
    const bodyAfterFirst = getBody(today);

    const repeatResult = drainCapturesInto(today, firstBatch);
    expect(repeatResult).toEqual({ applied: [], skipped: ['cap-1', 'cap-2'] });
    expect(getBody(today)).toBe(bodyAfterFirst);

    const overlappingBatch: CaptureItem[] = [
      firstBatch[1]!,
      {
        id: 'cap-3',
        text: 'Gamma',
        capturedAt: '2026-04-10T09:02:00.000Z',
        source: 'cli',
      },
    ];

    const overlapResult = drainCapturesInto(today, overlappingBatch);
    expect(overlapResult).toEqual({ applied: ['cap-3'], skipped: ['cap-2'] });
    expect(getBody(today)).toBe('Alpha\n\nBeta\n\nGamma');
  });

  it('inbox is per-device local (no cross-device duplicate drain); single-doc drain updates captures map and body in ONE transaction', () => {
    const today = createNoteDoc({
      kind: 'daily',
      createdAt: '2026-04-10T08:00:00.000Z',
      dailyDate: '2026-04-10',
    });

    let updateEvents = 0;
    today.on('update', () => {
      updateEvents++;
    });

    const items: CaptureItem[] = [
      {
        id: 'cap-a',
        text: 'One',
        capturedAt: '2026-04-10T10:00:00.000Z',
        source: 'tray',
      },
      {
        id: 'cap-b',
        text: 'Two',
        capturedAt: '2026-04-10T10:01:00.000Z',
        source: 'tray',
      },
    ];

    const res1 = drainCapturesInto(today, items);
    expect(res1.applied).toEqual(['cap-a', 'cap-b']);
    expect(updateEvents).toBe(1);
    expect(today.getMap('captures').size).toBe(2);
    expect(getBody(today)).toBe('One\n\nTwo');

    const res2 = drainCapturesInto(today, items);
    expect(res2.applied).toEqual([]);
    expect(updateEvents).toBe(1);
  });
});
