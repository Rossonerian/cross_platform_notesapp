import { PGlite } from '@electric-sql/pglite';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createEdgeApp } from '../src/app.js';
import type { ClosableExecutor, SqlExecutor, SqlRow } from '../src/db.js';
import { migrateDatabase } from '../src/migrate.js';
import {
  explainDbError,
  mergeEnv,
  parseEnv,
  runSelfhostCli,
} from '../src/selfhost.js';

function createPgliteClosableExecutor(pg: PGlite): ClosableExecutor {
  const exec: ClosableExecutor = {
    async query<T extends SqlRow = SqlRow>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<T[]> {
      const res = await pg.query<T>(sql, params ? [...params] : undefined);
      return res.rows;
    },
    async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return pg.transaction(async (tx) => {
        const txExec: SqlExecutor = {
          async query<R extends SqlRow = SqlRow>(
            sql: string,
            params?: readonly unknown[],
          ): Promise<R[]> {
            const res = await tx.query<R>(sql, params ? [...params] : undefined);
            return res.rows;
          },
          async transaction<U>(nested: (t: SqlExecutor) => Promise<U>): Promise<U> {
            return nested(txExec);
          },
        };
        return fn(txExec);
      });
    },
    async close(): Promise<void> {
      // PGlite instance lifecycle is managed by the test.
    },
  };
  return exec;
}

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'pebble-selfhost-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('selfhost env parsing and merging', () => {
  it('parses bare, single-quoted, double-quoted, export-prefixed, and multiline PEM values', () => {
    const raw = [
      '# Database settings',
      'DATABASE_URL=postgres://user:pass@localhost:5432/pebble?sslmode=require',
      "export CORS_ORIGINS='https://notes.example.com, https://app.example.com'",
      'CERT_LINE="first\\nsecond"',
      'CERT_BLOCK="first',
      'second"',
      'BARE_COMMENT=abc # trailing comment',
      'EMPTY_VAR=',
    ].join('\n');

    expect(parseEnv(raw)).toEqual({
      DATABASE_URL: 'postgres://user:pass@localhost:5432/pebble?sslmode=require',
      CORS_ORIGINS: 'https://notes.example.com, https://app.example.com',
      CERT_LINE: 'first\nsecond',
      CERT_BLOCK: 'first\nsecond',
      BARE_COMMENT: 'abc',
      EMPTY_VAR: '',
    });
  });

  it('keeps comments, unknown lines, and existing non-empty values when merging', () => {
    const existing = [
      '# Top comment',
      'DATABASE_URL=postgres://existing@localhost/db',
      'EDGE_BOOTSTRAP_SECRET=',
      'CUSTOM_KEEP=hello world',
      '',
    ].join('\n');

    const merged = mergeEnv(existing, {
      DATABASE_URL: 'postgres://new@localhost/other',
      EDGE_BOOTSTRAP_SECRET: 'new-secret-value-at-least-32-chars-long',
      POSTGRES_PASSWORD: 'hexpassword123',
    });

    expect(merged).toContain('# Top comment\n');
    expect(merged).toContain('DATABASE_URL=postgres://existing@localhost/db\n');
    expect(merged).toContain('EDGE_BOOTSTRAP_SECRET=new-secret-value-at-least-32-chars-long\n');
    expect(merged).toContain('CUSTOM_KEEP=hello world\n');
    expect(merged).toContain('POSTGRES_PASSWORD=hexpassword123\n');
    expect(merged).not.toContain('postgres://new@localhost/other');
  });

  it('round-trips written values through Node process.loadEnvFile', async () => {
    const dir = await makeTempDir();
    const envPath = join(dir, '.env');
    const pem = '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A\n-----END CERTIFICATE-----';

    const content = mergeEnv('', {
      DATABASE_URL: 'postgres://pebble:p$ss word@db.example.com:5432/pebble',
      DATABASE_CA_CERT: pem,
      EDGE_BOOTSTRAP_SECRET: 'abcDEF123_-xyz789012345678901234',
    });

    await writeFile(envPath, content, { mode: 0o600 });

    const saved = { ...process.env };
    try {
      delete process.env.DATABASE_URL;
      delete process.env.DATABASE_CA_CERT;
      delete process.env.EDGE_BOOTSTRAP_SECRET;

      process.loadEnvFile(envPath);

      expect(process.env.DATABASE_URL).toBe(
        'postgres://pebble:p$ss word@db.example.com:5432/pebble',
      );
      expect(process.env.DATABASE_CA_CERT).toBe(pem);
      expect(process.env.EDGE_BOOTSTRAP_SECRET).toBe('abcDEF123_-xyz789012345678901234');
    } finally {
      for (const key of ['DATABASE_URL', 'DATABASE_CA_CERT', 'EDGE_BOOTSTRAP_SECRET']) {
        if (saved[key] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = saved[key];
        }
      }
    }
  });
});

describe('selfhost CLI setup, check, and symlinks', () => {
  it('setup --docker is non-interactive, sets 0600, and keeps the same secrets on re-run', async () => {
    const dir = await makeTempDir();
    const envPath = join(dir, '.env');
    const out1: string[] = [];
    const err1: string[] = [];

    const code1 = await runSelfhostCli(['setup', '--docker'], {
      envPath,
      env: {},
      isTTY: false,
      stdout: (line) => out1.push(line),
      stderr: (line) => err1.push(line),
    });

    expect(code1).toBe(0);
    expect(err1).toEqual([]);
    expect(out1.join('\n')).toContain('docker compose --env-file apps/edge-api/.env up -d --build');

    const fileStats = await stat(envPath);
    expect(fileStats.mode & 0o777).toBe(0o600);

    const firstContent = await readFile(envPath, 'utf8');
    const firstParsed = parseEnv(firstContent);
    expect((firstParsed.EDGE_BOOTSTRAP_SECRET ?? '').length).toBeGreaterThanOrEqual(32);
    expect(firstParsed.POSTGRES_PASSWORD).toMatch(/^[0-9a-f]+$/);

    // Ensure umask or permissive existing mode is tightened back if needed and secrets don't change.
    await chmod(envPath, 0o600);
    const out2: string[] = [];
    const code2 = await runSelfhostCli(['setup', '--docker'], {
      envPath,
      env: {},
      isTTY: false,
      stdout: (line) => out2.push(line),
      stderr: () => undefined,
    });

    expect(code2).toBe(0);
    const secondParsed = parseEnv(await readFile(envPath, 'utf8'));
    expect(secondParsed).toEqual(firstParsed);
  });

  it('stops when the existing bootstrap secret is too short', async () => {
    const envPath = join(await makeTempDir(), '.env');
    await writeFile(envPath, 'EDGE_BOOTSTRAP_SECRET=short-one\n', { mode: 0o600 });
    const err: string[] = [];
    const code = await runSelfhostCli(['setup', '--docker'], {
      envPath,
      env: {},
      isTTY: false,
      stdout: () => undefined,
      stderr: (line) => err.push(line),
    });
    expect(code).toBe(1);
    expect(err.join('\n')).toContain('32 characters');
    expect(err.join('\n')).not.toContain('short-one');
    expect(await readFile(envPath, 'utf8')).toBe('EDGE_BOOTSTRAP_SECRET=short-one\n');
  });

  it('refuses to write through a symlink', async () => {
    const dir = await makeTempDir();
    const targetPath = join(dir, 'real.env');
    const linkPath = join(dir, '.env');
    await writeFile(targetPath, '', 'utf8');
    await symlink(targetPath, linkPath);

    const err: string[] = [];
    const code = await runSelfhostCli(['setup', '--docker'], {
      envPath: linkPath,
      env: {},
      isTTY: false,
      stdout: () => undefined,
      stderr: (line) => err.push(line),
    });

    expect(code).toBe(1);
    expect(err.join('\n')).toContain('symbolic link');
  });

  it('refuses a postgres:// URL passed on the command line', async () => {
    const dir = await makeTempDir();
    const envPath = join(dir, '.env');
    const err: string[] = [];
    const secretUrl = 'postgres://alice:supersecretpass@db.example.com:5432/pebble';

    const code = await runSelfhostCli(['setup', secretUrl], {
      envPath,
      env: {},
      isTTY: false,
      stdout: () => undefined,
      stderr: (line) => err.push(line),
    });

    expect(code).toBe(1);
    const stderrText = err.join('\n');
    expect(stderrText).toContain('other programs');
    expect(stderrText).not.toContain('supersecretpass');
    expect(stderrText).not.toContain(secretUrl);
  });

  it('never leaks secrets or URLs in captured output on setup or check failures', async () => {
    const dir = await makeTempDir();
    const envPath = join(dir, '.env');
    const secretUrl = 'postgres://secretuser:secretpass123@db.example.com:5432/pebble';
    const shortSecret = 'too-short-secret-value';

    const setupOut: string[] = [];
    const setupErr: string[] = [];
    const setupCode = await runSelfhostCli(['setup'], {
      envPath,
      env: { DATABASE_URL: secretUrl },
      isTTY: false,
      stdout: (line) => setupOut.push(line),
      stderr: (line) => setupErr.push(line),
      createDb: () => ({
        async query() {
          const e = new Error(`password authentication failed for ${secretUrl}`) as Error & {
            code?: string;
          };
          e.code = '28P01';
          throw e;
        },
        async transaction() {
          throw new Error('unused');
        },
        async close() {
          // noop
        },
      }),
    });

    expect(setupCode).toBe(1);
    const setupCombined = [...setupOut, ...setupErr].join('\n');
    expect(setupCombined).not.toContain('secretuser');
    expect(setupCombined).not.toContain('secretpass123');
    expect(setupCombined).not.toContain('db.example.com');

    await writeFile(
      envPath,
      `DATABASE_URL=${secretUrl}\nEDGE_BOOTSTRAP_SECRET=${shortSecret}\n`,
      { mode: 0o600 },
    );

    const checkOut: string[] = [];
    const checkErr: string[] = [];
    const checkCode = await runSelfhostCli(['check'], {
      envPath,
      env: {},
      stdout: (line) => checkOut.push(line),
      stderr: (line) => checkErr.push(line),
      createDb: () => ({
        async query() {
          const e = new Error(`ECONNREFUSED ${secretUrl}`) as Error & { code?: string };
          e.code = 'ECONNREFUSED';
          throw e;
        },
        async transaction() {
          throw new Error('unused');
        },
        async close() {
          // noop
        },
      }),
    });

    expect(checkCode).toBe(1);
    const checkCombined = [...checkOut, ...checkErr].join('\n');
    expect(checkCombined).not.toContain('secretuser');
    expect(checkCombined).not.toContain('secretpass123');
    expect(checkCombined).not.toContain(shortSecret);
    expect(checkCombined).not.toContain('db.example.com');
  });

  it('check reports ok for all items on a migrated PGlite database', async () => {
    const dir = await makeTempDir();
    const envPath = join(dir, '.env');
    await writeFile(
      envPath,
      [
        'DATABASE_URL=postgres://postgres:pw@localhost:5432/pebble',
        'EDGE_BOOTSTRAP_SECRET=12345678901234567890123456789012',
      ].join('\n'),
      { mode: 0o600 },
    );

    const pg = new PGlite();
    const db = createPgliteClosableExecutor(pg);
    await migrateDatabase(db);

    const out: string[] = [];
    const code = await runSelfhostCli(['check'], {
      envPath,
      env: {},
      stdout: (line) => out.push(line),
      stderr: () => undefined,
      createDb: () => db,
    });

    expect(code).toBe(0);
    const text = out.join('\n');
    expect(text).toContain('DATABASE_URL: ok');
    expect(text).toContain('EDGE_BOOTSTRAP_SECRET: ok');
    expect(text).toContain('Database connection: ok');
    expect(text).toContain('Table notes: ok');
    expect(text).toContain('Table edge_pairing_codes: ok');
  });
});

describe('explainDbError', () => {
  const secretUrl = 'postgres://myuser:mypass@db.abcdefgh.supabase.co:5432/postgres';

  it('maps known Postgres, network, and TLS error codes without leaking credentials', () => {
    const withCode = (code: string): Error & { code: string } =>
      Object.assign(new Error(`raw ${secretUrl}`), { code });

    expect(explainDbError(withCode('28P01'), secretUrl)).toContain('percent-encoded');
    expect(explainDbError(withCode('3D000'), secretUrl)).toContain('No such database');

    const enotfoundSupabase = explainDbError(withCode('ENOTFOUND'), secretUrl);
    expect(enotfoundSupabase).toContain('host not found');
    expect(enotfoundSupabase).toContain('Session pooler');

    const enotfoundOther = explainDbError(
      withCode('ENOTFOUND'),
      'postgres://u:p@db.example.com:5432/app',
    );
    expect(enotfoundOther).toContain('host not found');
    expect(enotfoundOther).not.toContain('Session pooler');

    expect(explainDbError(withCode('ENETUNREACH'), secretUrl)).toContain('Session pooler');
    expect(explainDbError(withCode('EHOSTUNREACH'), secretUrl)).toContain('Session pooler');
    expect(explainDbError(withCode('ECONNREFUSED'), secretUrl)).toContain('asleep, or blocked');
    expect(explainDbError(withCode('ETIMEDOUT'), secretUrl)).toContain('asleep, or blocked');

    for (const certCode of [
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    ]) {
      expect(explainDbError(withCode(certCode), secretUrl)).toContain('DATABASE_CA_FILE');
    }

    expect(explainDbError(withCode('XX000'), secretUrl)).toBe('Database error (XX000).');

    // Looks inside AggregateError.errors and err.cause
    const agg = new AggregateError([withCode('ECONNREFUSED')], 'failed');
    expect(explainDbError(agg, secretUrl)).toContain('asleep, or blocked');

    const wrapped = new Error('outer', { cause: withCode('28P01') });
    expect(explainDbError(wrapped, secretUrl)).toContain('percent-encoded');

    expect(explainDbError(wrapped, secretUrl)).not.toContain('myuser');
    expect(explainDbError(wrapped, secretUrl)).not.toContain('mypass');
  });
});

describe('selfhost recover', () => {
  it('issues a 10-minute pairing code accepted by POST /v1/pair/claim for the same vault', async () => {
    const dir = await makeTempDir();
    const envPath = join(dir, '.env');
    await writeFile(
      envPath,
      [
        'DATABASE_URL=postgres://postgres:pw@localhost:5432/pebble',
        'EDGE_BOOTSTRAP_SECRET=12345678901234567890123456789012',
      ].join('\n'),
      { mode: 0o600 },
    );

    const pg = new PGlite();
    const db = createPgliteClosableExecutor(pg);
    await migrateDatabase(db);

    const vaultId = '11111111-2222-3333-4444-555555555555';
    await db.query(
      `INSERT INTO edge_vaults (vault_id, user_id, e2ee_enabled)
       VALUES ($1, $2, TRUE)`,
      [vaultId, vaultId],
    );

    const out: string[] = [];
    const err: string[] = [];
    const exitCode = await runSelfhostCli(['recover'], {
      envPath,
      env: {},
      isTTY: false,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      createDb: () => db,
    });

    expect(exitCode).toBe(0);
    expect(err).toEqual([]);
    const output = out.join('\n');
    expect(output).toContain('11111111');
    expect(output).toContain('passphrase or recovery file');

    const match = /Pairing code \(expires in 10 minutes\): (\S+)/.exec(output);
    expect(match).not.toBeNull();
    const code = match?.[1] ?? '';
    expect(code.length).toBeGreaterThan(10);

    const app = createEdgeApp({
      db,
      bootstrapSecret: '12345678901234567890123456789012',
    });
    const claimRes = await app.request('/v1/pair/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, deviceName: 'Recovered Laptop' }),
    });
    expect(claimRes.status).toBe(200);
    const claimBody = (await claimRes.json()) as {
      vaultId: string;
      token: string;
      e2ee: { enabled: boolean };
    };
    expect(claimBody.vaultId).toBe(vaultId);
    expect(claimBody.token.length).toBeGreaterThan(20);
    expect(claimBody.e2ee.enabled).toBe(true);
  });
});
