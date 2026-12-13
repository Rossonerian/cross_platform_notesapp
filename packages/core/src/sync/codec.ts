import { newId } from '../ids';
import type { SyncDelta } from '../types';

const B64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
}

export function bytesToBase64(b: Uint8Array): string {
  if (b.length === 0) {
    return '';
  }
  const parts: string[] = [];
  for (let i = 0; i < b.length; i += 3) {
    const b0 = b[i] ?? 0;
    const hasB1 = i + 1 < b.length;
    const hasB2 = i + 2 < b.length;
    const b1 = hasB1 ? (b[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (b[i + 2] ?? 0) : 0;

    const triple = (b0 << 16) | (b1 << 8) | b2;
    parts.push(
      B64_CHARS[(triple >> 18) & 0x3f] ?? '',
      B64_CHARS[(triple >> 12) & 0x3f] ?? '',
      hasB1 ? (B64_CHARS[(triple >> 6) & 0x3f] ?? '') : '=',
      hasB2 ? (B64_CHARS[triple & 0x3f] ?? '') : '=',
    );
  }
  return parts.join('');
}

export function base64ToBytes(s: string): Uint8Array {
  if (s.length === 0) {
    return new Uint8Array(0);
  }
  if (s.length % 4 !== 0) {
    throw new Error('Invalid base64 length');
  }

  let pad = 0;
  if (s.endsWith('==')) {
    pad = 2;
  } else if (s.endsWith('=')) {
    pad = 1;
  }

  const outLen = (s.length / 4) * 3 - pad;
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < s.length; i += 4) {
    const c0 = decodeB64Char(s.charCodeAt(i));
    const c1 = decodeB64Char(s.charCodeAt(i + 1));
    const isLast = i + 4 === s.length;
    const c2 = isLast && pad >= 2 ? 0 : decodeB64Char(s.charCodeAt(i + 2));
    const c3 = isLast && pad >= 1 ? 0 : decodeB64Char(s.charCodeAt(i + 3));

    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < outLen) {
      out[outIdx++] = (triple >> 8) & 0xff;
    }
    if (outIdx < outLen) {
      out[outIdx++] = triple & 0xff;
    }
  }

  return out;
}

function decodeB64Char(code: number): number {
  if (code < 0 || code >= 128) {
    throw new Error('Invalid base64 character');
  }
  const val = B64_LOOKUP[code];
  if (val === undefined || val === -1) {
    throw new Error('Invalid base64 character');
  }
  return val;
}

export function bytesToPgHex(b: Uint8Array): string {
  let out = '\\x';
  for (let i = 0; i < b.length; i++) {
    out += (b[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

export function pgHexToBytes(s: string): Uint8Array {
  if (!s.startsWith('\\x')) {
    throw new Error('Invalid pg hex prefix');
  }
  const hex = s.slice(2);
  if (hex.length % 2 !== 0) {
    throw new Error('Invalid pg hex length');
  }
  if (!/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error('Invalid pg hex character');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function makeDelta(a: {
  noteId: string;
  clientId: string;
  update: Uint8Array;
  encrypted: boolean;
  now?: Date;
}): SyncDelta {
  return {
    clientUpdateId: newId(),
    noteId: a.noteId,
    clientId: a.clientId,
    payloadB64: bytesToBase64(a.update),
    encrypted: a.encrypted,
    createdAt: (a.now ?? new Date()).toISOString(),
  };
}

export function deltaBytes(d: SyncDelta): Uint8Array {
  return base64ToBytes(d.payloadB64);
}
