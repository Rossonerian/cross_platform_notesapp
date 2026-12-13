import { describe, expect, it } from 'vitest';
import { validate as uuidValidate } from 'uuid';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToPgHex,
  deltaBytes,
  makeDelta,
  pgHexToBytes,
} from '../src/sync/codec';

describe('sync/codec', () => {
  it('base64 round-trips empty, 1, 2, 3, 255-byte, and random 10k-byte arrays', () => {
    const cases: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array([42]),
      new Uint8Array([1, 2]),
      new Uint8Array([1, 2, 3]),
      Uint8Array.from({ length: 255 }, (_, i) => i),
      globalThis.crypto.getRandomValues(new Uint8Array(10_000)),
    ];
    for (const arr of cases) {
      const encoded = bytesToBase64(arr);
      const decoded = base64ToBytes(encoded);
      expect(decoded).toEqual(arr);
    }
  });

  it('base64 matches known vectors', () => {
    const enc = new TextEncoder();
    expect(bytesToBase64(enc.encode(''))).toBe('');
    expect(bytesToBase64(enc.encode('f'))).toBe('Zg==');
    expect(bytesToBase64(enc.encode('foobar'))).toBe('Zm9vYmFy');
    expect(base64ToBytes('')).toEqual(enc.encode(''));
    expect(base64ToBytes('Zg==')).toEqual(enc.encode('f'));
    expect(base64ToBytes('Zm9vYmFy')).toEqual(enc.encode('foobar'));
  });

  it('pg hex round-trips and decodes case-insensitively', () => {
    const bytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
    expect(bytesToPgHex(bytes)).toBe('\\xdeadbeef');
    expect(pgHexToBytes('\\xDEADbeef')).toEqual(bytes);
    expect(pgHexToBytes('\\x')).toEqual(new Uint8Array(0));
  });

  it('pgHexToBytes throws on odd length and invalid chars', () => {
    expect(() => pgHexToBytes('\\x123')).toThrow();
    expect(() => pgHexToBytes('\\xzz')).toThrow();
    expect(() => pgHexToBytes('deadbeef')).toThrow();
  });

  it('makeDelta creates UUIDv4 clientUpdateId, ISO createdAt, and round-trips deltaBytes', () => {
    const update = new Uint8Array([10, 20, 30, 40]);
    const delta = makeDelta({
      noteId: '11111111-1111-4111-8111-111111111111',
      clientId: 'client-1',
      update,
      encrypted: false,
      now: new Date('2026-04-19T12:00:00.000Z'),
    });
    expect(uuidValidate(delta.clientUpdateId)).toBe(true);
    expect(delta.createdAt).toBe('2026-04-19T12:00:00.000Z');
    expect(deltaBytes(delta)).toEqual(update);
  });
});
