import { describe, expect, it, vi } from 'vitest';
import {
  buildPgConfig,
  runClientTransaction,
  type PoolLikeClient,
} from '../src/db.js';

describe('db helpers', () => {
  describe('buildPgConfig', () => {
    it('disables ssl for loopback and single-label container hosts', () => {
      for (const url of [
        'postgres://user:pass@localhost:5432/pebble',
        'postgresql://user:pass@127.0.0.1:5432/pebble',
        'postgres://user:pass@[::1]:5432/pebble',
        'postgres://user:pass@db:5432/pebble',
      ]) {
        const cfg = buildPgConfig(url);
        expect(cfg.ssl).toBe(false);
        expect(cfg.connectionTimeoutMillis).toBe(10_000);
        expect(cfg.query_timeout).toBe(30_000);
      }
    });

    it('requires verified TLS for remote hosts and supports PEM caCert with literal \\n', () => {
      const cfg = buildPgConfig('postgres://user:secret@db.example.com:5432/pebble');
      expect(cfg.ssl).toEqual({ rejectUnauthorized: true });

      const ca = '-----BEGIN CERTIFICATE-----\\nABC\\n-----END CERTIFICATE-----';
      const cfgCa = buildPgConfig('postgres://user:secret@db.example.com:5432/pebble', ca);
      expect(cfgCa.ssl).toEqual({
        rejectUnauthorized: true,
        ca: '-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----',
      });
    });

    it('strips sslmode and related TLS query params from connectionString', () => {
      const cfg = buildPgConfig(
        'postgres://user:secret@db.example.com:5432/pebble?sslmode=require&sslrootcert=/tmp/ca&sslcert=/tmp/c&sslkey=/tmp/k&uselibpqcompat=true&channel_binding=require&application_name=pebble',
      );
      const parsed = new URL(cfg.connectionString);
      expect(parsed.searchParams.has('sslmode')).toBe(false);
      expect(parsed.searchParams.has('sslrootcert')).toBe(false);
      expect(parsed.searchParams.has('sslcert')).toBe(false);
      expect(parsed.searchParams.has('sslkey')).toBe(false);
      expect(parsed.searchParams.has('uselibpqcompat')).toBe(false);
      expect(parsed.searchParams.has('channel_binding')).toBe(false);
      expect(parsed.searchParams.get('application_name')).toBe('pebble');
    });

    it('rejects sslmode=disable and sslmode=no-verify on remote hosts without echoing the URL', () => {
      for (const mode of ['disable', 'no-verify']) {
        const secretUrl = `postgres://admin:top-secret-pw@db.example.com:5432/pebble?sslmode=${mode}`;
        let caught: Error | undefined;
        try {
          buildPgConfig(secretUrl);
        } catch (err) {
          caught = err as Error;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(caught?.message.toLowerCase()).toContain('encryption');
        expect(caught?.message).not.toContain('top-secret-pw');
        expect(caught?.message).not.toContain('db.example.com');
      }
    });

    it('rejects invalid URLs and non-postgres protocols without echoing the URL', () => {
      for (const badUrl of [
        'not-a-url',
        'https://user:secret@db.example.com/pebble',
        'mysql://user:secret@db.example.com/pebble',
      ]) {
        let caught: Error | undefined;
        try {
          buildPgConfig(badUrl);
        } catch (err) {
          caught = err as Error;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(caught?.message).not.toContain('secret');
        expect(caught?.message).not.toContain('db.example.com');
      }
    });
  });

  describe('runClientTransaction', () => {
    it('keeps the original error when ROLLBACK fails and passes rollback error to release', async () => {
      const release = vi.fn();
      const client: PoolLikeClient = {
        query: vi.fn(async (sql: string) => {
          if (sql === 'ROLLBACK') {
            throw new Error('rollback failed');
          }
          return { rows: [] };
        }),
        release,
      };

      const original = new Error('original query error');
      await expect(
        runClientTransaction(client, async () => {
          throw original;
        }),
      ).rejects.toBe(original);

      expect(release).toHaveBeenCalledTimes(1);
      expect(release.mock.calls[0]?.[0]).toBeInstanceOf(Error);
      expect((release.mock.calls[0]?.[0] as Error).message).toBe('rollback failed');
    });

    it('releases healthy client without error when fn throws and ROLLBACK succeeds', async () => {
      const release = vi.fn();
      const client: PoolLikeClient = {
        query: vi.fn(async () => ({ rows: [] })),
        release,
      };

      const expectedErr = new Error('expected 409');
      await expect(
        runClientTransaction(client, async () => {
          throw expectedErr;
        }),
      ).rejects.toBe(expectedErr);

      expect(release).toHaveBeenCalledTimes(1);
      expect(release.mock.calls[0]).toEqual([]);
    });

    it('commits and releases client without error on success', async () => {
      const release = vi.fn();
      const query = vi.fn(async () => ({ rows: [{ ok: true }] }));
      const client: PoolLikeClient = { query, release };

      const out = await runClientTransaction(client, async (tx) => {
        const rows = await tx.query<{ ok: boolean }>('SELECT 1 AS ok');
        return rows[0]?.ok;
      });

      expect(out).toBe(true);
      expect(query).toHaveBeenNthCalledWith(1, 'BEGIN');
      expect(query).toHaveBeenNthCalledWith(2, 'SELECT 1 AS ok', undefined);
      expect(query).toHaveBeenNthCalledWith(3, 'COMMIT');
      expect(release).toHaveBeenCalledWith();
    });
  });
});
