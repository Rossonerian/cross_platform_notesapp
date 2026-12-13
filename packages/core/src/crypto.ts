import { base64ToBytes, bytesToBase64 } from './sync/codec';

export const PBKDF2_ITERATIONS = 600_000;

export class DecryptError extends Error {
  constructor(message = 'Decryption failed') {
    super(message);
    this.name = 'DecryptError';
  }
}

export function generateSalt(): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(16));
}

export async function deriveKey(
  passphrase: string,
  salt: Uint8Array,
  iterations = PBKDF2_ITERATIONS,
): Promise<CryptoKey> {
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );

  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: new Uint8Array(salt),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
}

export async function encrypt(
  key: CryptoKey,
  plain: Uint8Array,
): Promise<Uint8Array> {
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const cipherBuf = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce },
    key,
    new Uint8Array(plain),
  );
  const cipherBytes = new Uint8Array(cipherBuf);
  const out = new Uint8Array(nonce.length + cipherBytes.length);
  out.set(nonce, 0);
  out.set(cipherBytes, nonce.length);
  return out;
}

export async function decrypt(
  key: CryptoKey,
  payload: Uint8Array,
): Promise<Uint8Array> {
  if (payload.length < 28) {
    throw new DecryptError('Ciphertext payload too short');
  }
  const nonce = payload.slice(0, 12);
  const ciphertext = payload.slice(12);
  try {
    const plainBuf = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce },
      key,
      ciphertext,
    );
    return new Uint8Array(plainBuf);
  } catch {
    throw new DecryptError('Decryption failed');
  }
}

interface RecoveryFilePayload {
  v: number;
  kdf: string;
  iterations: number;
  salt: string;
  key: string;
}

export async function exportRecoveryFile(
  key: CryptoKey,
  salt: Uint8Array,
  iterations: number,
): Promise<string> {
  const rawKey = new Uint8Array(
    await globalThis.crypto.subtle.exportKey('raw', key),
  );
  const payload: RecoveryFilePayload = {
    v: 1,
    kdf: 'PBKDF2-SHA256',
    iterations,
    salt: bytesToBase64(salt),
    key: bytesToBase64(rawKey),
  };
  return JSON.stringify(payload);
}

export async function importRecoveryFile(
  json: string,
): Promise<{ key: CryptoKey; salt: Uint8Array; iterations: number }> {
  const parsed = JSON.parse(json) as Partial<RecoveryFilePayload>;
  if (
    parsed.v !== 1 ||
    typeof parsed.iterations !== 'number' ||
    typeof parsed.salt !== 'string' ||
    typeof parsed.key !== 'string'
  ) {
    throw new Error('Invalid recovery file');
  }
  const salt = base64ToBytes(parsed.salt);
  const rawKey = base64ToBytes(parsed.key);
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    new Uint8Array(rawKey),
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  return { key, salt, iterations: parsed.iterations };
}

const KEY_CHECK_PLAINTEXT = 'pebble-key-check';

export async function makeKeyCheck(key: CryptoKey): Promise<string> {
  const encrypted = await encrypt(
    key,
    new TextEncoder().encode(KEY_CHECK_PLAINTEXT),
  );
  return bytesToBase64(encrypted);
}

export async function verifyKeyCheck(
  key: CryptoKey,
  check: string,
): Promise<boolean> {
  try {
    const payload = base64ToBytes(check);
    const plain = await decrypt(key, payload);
    return new TextDecoder().decode(plain) === KEY_CHECK_PLAINTEXT;
  } catch {
    return false;
  }
}
