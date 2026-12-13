import { describe, expect, it } from 'vitest';
import {
  DecryptError,
  PBKDF2_ITERATIONS,
  decrypt,
  deriveKey,
  encrypt,
  exportRecoveryFile,
  generateSalt,
  importRecoveryFile,
  makeKeyCheck,
  verifyKeyCheck,
} from '../src/crypto';

describe('crypto', () => {
  const TEST_ITERATIONS = 1000;

  it('PBKDF2_ITERATIONS is at least 600000', () => {
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(600_000);
  });

  it('encrypt/decrypt round-trips and uses random nonce', async () => {
    const salt = generateSalt();
    const key = await deriveKey('correct horse battery staple', salt, TEST_ITERATIONS);
    const plain = new TextEncoder().encode('hello pebble');

    const c1 = await encrypt(key, plain);
    const c2 = await encrypt(key, plain);

    expect(c1.length).toBe(12 + plain.length + 16);
    expect(c1).not.toEqual(c2);
    expect(await decrypt(key, c1)).toEqual(plain);
    expect(await decrypt(key, c2)).toEqual(plain);
  });

  it('wrong passphrase rejects with DecryptError', async () => {
    const salt = generateSalt();
    const keyA = await deriveKey('passphrase-a', salt, TEST_ITERATIONS);
    const keyB = await deriveKey('passphrase-b', salt, TEST_ITERATIONS);
    const cipher = await encrypt(keyA, new TextEncoder().encode('secret'));

    await expect(decrypt(keyB, cipher)).rejects.toBeInstanceOf(DecryptError);
  });

  it('tampered byte rejects with DecryptError', async () => {
    const salt = generateSalt();
    const key = await deriveKey('passphrase-a', salt, TEST_ITERATIONS);
    const cipher = await encrypt(key, new TextEncoder().encode('secret'));
    const tampered = new Uint8Array(cipher);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;

    await expect(decrypt(key, tampered)).rejects.toBeInstanceOf(DecryptError);
  });

  it('verifyKeyCheck returns true for matching key and false for wrong key', async () => {
    const salt = generateSalt();
    const keyA = await deriveKey('passphrase-a', salt, TEST_ITERATIONS);
    const keyB = await deriveKey('passphrase-b', salt, TEST_ITERATIONS);
    const check = await makeKeyCheck(keyA);

    expect(await verifyKeyCheck(keyA, check)).toBe(true);
    expect(await verifyKeyCheck(keyB, check)).toBe(false);
    expect(await verifyKeyCheck(keyA, 'not-valid-base64!')).toBe(false);
  });

  it('recovery file export -> import decrypts earlier ciphertext', async () => {
    const salt = generateSalt();
    const key = await deriveKey('passphrase-a', salt, TEST_ITERATIONS);
    const plain = new TextEncoder().encode('recoverable note');
    const cipher = await encrypt(key, plain);

    const recoveryJson = await exportRecoveryFile(key, salt, TEST_ITERATIONS);
    const imported = await importRecoveryFile(recoveryJson);

    expect(imported.iterations).toBe(TEST_ITERATIONS);
    expect(imported.salt).toEqual(salt);
    expect(await decrypt(imported.key, cipher)).toEqual(plain);
  });
});
