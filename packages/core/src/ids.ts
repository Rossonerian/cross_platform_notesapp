import { v4 as uuidv4, v5 as uuidv5, validate as uuidValidate } from 'uuid';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function newId(): string {
  return uuidv4();
}

export function isIsoDate(s: string): boolean {
  const match = ISO_DATE_RE.exec(s);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function dailyNoteId(vaultId: string, date: string): string {
  if (!uuidValidate(vaultId)) {
    throw new Error(`Invalid vaultId: ${vaultId}`);
  }
  if (!isIsoDate(date)) {
    throw new Error(`Invalid date: ${date}`);
  }
  return uuidv5(`daily:${date}`, vaultId);
}

export function localDateString(d: Date): string {
  const year = String(d.getFullYear()).padStart(4, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addDays(date: string, n: number): string {
  if (!isIsoDate(date)) {
    throw new Error(`Invalid date: ${date}`);
  }
  const match = ISO_DATE_RE.exec(date)!;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const d = new Date(Date.UTC(year, month - 1, day + n));
  const outYear = String(d.getUTCFullYear()).padStart(4, '0');
  const outMonth = String(d.getUTCMonth() + 1).padStart(2, '0');
  const outDay = String(d.getUTCDate()).padStart(2, '0');
  return `${outYear}-${outMonth}-${outDay}`;
}
