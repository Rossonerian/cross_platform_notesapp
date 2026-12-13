import { describe, expect, it } from 'vitest';
import { validate as uuidValidate } from 'uuid';
import {
  addDays,
  dailyNoteId,
  isIsoDate,
  localDateString,
  newId,
} from '../src/ids';

describe('ids', () => {
  const vaultA = '11111111-1111-4111-8111-111111111111';
  const vaultB = '22222222-2222-4222-8222-222222222222';

  it('newId returns a valid UUIDv4', () => {
    const id = newId();
    expect(uuidValidate(id)).toBe(true);
    expect(id).not.toBe(newId());
  });

  it('dailyNoteId is deterministic for same (vault, date)', () => {
    const a = dailyNoteId(vaultA, '2026-04-19');
    const b = dailyNoteId(vaultA, '2026-04-19');
    expect(a).toBe(b);
    expect(uuidValidate(a)).toBe(true);
  });

  it('dailyNoteId differs across vaults', () => {
    expect(dailyNoteId(vaultA, '2026-04-19')).not.toBe(
      dailyNoteId(vaultB, '2026-04-19'),
    );
  });

  it('dailyNoteId differs across dates', () => {
    expect(dailyNoteId(vaultA, '2026-04-19')).not.toBe(
      dailyNoteId(vaultA, '2026-04-20'),
    );
  });

  it('dailyNoteId throws on invalid dates and bad vault uuid', () => {
    expect(() => dailyNoteId(vaultA, '2026-02-30')).toThrow();
    expect(() => dailyNoteId(vaultA, '2026-2-3')).toThrow();
    expect(() => dailyNoteId('not-a-uuid', '2026-04-19')).toThrow();
  });

  it('isIsoDate validates strict YYYY-MM-DD and real calendar dates', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2024-02-29')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('2026-2-3')).toBe(false);
    expect(isIsoDate('2026-13-01')).toBe(false);
  });

  it('addDays handles month/year end and DST dates', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30');
    expect(addDays('2026-10-25', 1)).toBe('2026-10-26');
    expect(addDays('2026-11-01', 1)).toBe('2026-11-02');
  });

  it('localDateString returns YYYY-MM-DD shape', () => {
    const s = localDateString(new Date(2026, 3, 5, 23, 59, 59));
    expect(s).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(s).toBe('2026-04-05');
  });
});
