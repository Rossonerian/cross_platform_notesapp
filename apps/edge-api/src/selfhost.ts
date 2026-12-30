import { randomBytes } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { parseEnv as parseEnvFile } from 'node:util';
import { PAIR_CODE_TTL_MS, randomBase64Url, sha256Hex } from './app.js';
import {
  buildPgConfig,
  createPgPoolExecutor,
  type ClosableExecutor,
  type SqlExecutor,
} from './db.js';
import { readServerConfig } from './env.js';
import { loadLocalEnvFile, localEnvPath } from './env-file.js';
import { migrateDatabase } from './migrate.js';

const EXPECTED_TABLES = [
  'notes',
  'note_updates',
  'assets',
  'edge_vaults',
  'edge_devices',
  'edge_pairing_codes',
] as const;

const CERT_ERROR_CODES = new Set([
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
]);

export interface SelfhostIo {
  envPath?: string;
  env?: Record<string, string | undefined>;
  isTTY?: boolean;
  prompt?: (question: string) => Promise<string>;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  createDb?: (databaseUrl: string, caCert?: string) => ClosableExecutor;
}

/** Same rules as process.loadEnvFile, so setup and the server read the file alike. */
export function parseEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parseEnvFile(content.replace(/\r\n/g, '\n')))) {
    result[key] = value ?? '';
  }
  return result;
}

function formatEnvValue(key: string, value: string): string {
  if (value === '') {
    return '';
  }
  if (/^[A-Za-z0-9_./:@%?=&+,~-]+$/.test(value)) {
    return value;
  }
  if (!value.includes("'") && !value.includes('\n') && !value.includes('\r')) {
    return `'${value}'`;
  }
  const normalized = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (
    normalized.includes('-----BEGIN ') &&
    !normalized.includes('"') &&
    !normalized.includes('$') &&
    !normalized.includes('\\')
  ) {
    return `"${normalized.replace(/\n/g, '\\n')}"`;
  }
  throw new Error(
    `Cannot safely write ${key}: value contains characters (such as single quotes with newlines or $) that are not supported in .env files.`,
  );
}

export function mergeEnv(
  existingContent: string,
  updates: Record<string, string | undefined>,
): string {
  const existingValues = parseEnv(existingContent);
  const handled = new Set<string>();
  const rawLines =
    existingContent.length > 0 ? existingContent.replace(/\r\n/g, '\n').split('\n') : [];
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const outLines: string[] = [];
  for (const line of rawLines) {
    const match = /^\s*(export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=.*$/.exec(line);
    if (!match) {
      outLines.push(line);
      continue;
    }
    const exportPrefix = match[1] ?? '';
    const key = match[2] ?? '';
    if (!Object.prototype.hasOwnProperty.call(updates, key)) {
      outLines.push(line);
      continue;
    }

    const oldVal = existingValues[key] ?? '';
    const newVal = updates[key];
    if (oldVal.length > 0) {
      outLines.push(line);
      handled.add(key);
    } else if (!handled.has(key) && newVal !== undefined && newVal.length > 0) {
      outLines.push(`${exportPrefix}${key}=${formatEnvValue(key, newVal)}`);
      handled.add(key);
    } else {
      outLines.push(line);
    }
  }

  for (const [key, val] of Object.entries(updates)) {
    if (!handled.has(key) && val !== undefined && val.length > 0) {
      outLines.push(`${key}=${formatEnvValue(key, val)}`);
    }
  }

  return outLines.length > 0 ? `${outLines.join('\n')}\n` : '';
}

async function readExistingEnvFile(filePath: string): Promise<string> {
  try {
    const stats = await lstat(filePath);
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to use ${filePath} because it is a symbolic link.`);
    }
    return await readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return '';
    }
    throw err;
  }
}

async function writeEnvFileAtomic(filePath: string, content: string): Promise<void> {
  try {
    const stats = await lstat(filePath);
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing to write to ${filePath} because it is a symbolic link.`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }

  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true });
  const tmpPath = join(dir, `.env.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);

  let wrote = false;
  try {
    const fh = await open(tmpPath, 'wx', 0o600);
    try {
      await fh.writeFile(content, 'utf8');
      await fh.chmod(0o600);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmpPath, filePath);
    wrote = true;
  } finally {
    if (!wrote) {
      await unlink(tmpPath).catch(() => undefined);
    }
  }
}

function collectErrorCodes(err: unknown, seen = new Set<unknown>()): string[] {
  if (!err || typeof err !== 'object' || seen.has(err)) {
    return [];
  }
  seen.add(err);

  const codes: string[] = [];
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && code.length > 0) {
    codes.push(code);
  }

  const nestedErrors = (err as { errors?: unknown }).errors;
  if (Array.isArray(nestedErrors)) {
    for (const item of nestedErrors) {
      codes.push(...collectErrorCodes(item, seen));
    }
  }

  if ('cause' in err && (err as { cause?: unknown }).cause !== undefined) {
    codes.push(...collectErrorCodes((err as { cause?: unknown }).cause, seen));
  }

  return codes;
}

function isSupabaseDirectHost(databaseUrl?: string): boolean {
  if (!databaseUrl) {
    return false;
  }
  try {
    const parsed = new URL(databaseUrl.trim());
    return /^db\.[a-z0-9-]+\.supabase\.co$/i.test(parsed.hostname);
  } catch {
    return false;
  }
}

export function explainDbError(err: unknown, databaseUrl?: string): string {
  const codes = collectErrorCodes(err);
  const supabaseHint = isSupabaseDirectHost(databaseUrl)
    ? ' This db.<ref>.supabase.co address needs IPv6. Use the "Session pooler" address from Supabase\'s Connect screen.'
    : '';

  if (codes.includes('28P01')) {
    return 'Wrong database password. Special characters in a password must be percent-encoded.';
  }
  if (codes.includes('3D000')) {
    return 'No such database on that server. Check the database name at the end of DATABASE_URL.';
  }
  for (const code of codes) {
    if (CERT_ERROR_CODES.has(code)) {
      return 'The provider uses its own certificate. Download it (Supabase: Database settings, SSL; Aiven: service overview, CA certificate) and add DATABASE_CA_FILE=/path/to/the/file to apps/edge-api/.env. Then run "pnpm selfhost setup" again.';
    }
  }
  if (codes.includes('ENOTFOUND')) {
    return `Database host not found.${supabaseHint}`;
  }
  if (codes.includes('ENETUNREACH') || codes.includes('EHOSTUNREACH')) {
    return `Cannot reach the database network.${supabaseHint}`;
  }
  if (codes.includes('ECONNREFUSED') || codes.includes('ETIMEDOUT')) {
    return 'Cannot reach the database. The server may be off, asleep, or blocked by a firewall.';
  }

  const firstCode = codes[0];
  return firstCode ? `Database error (${firstCode}).` : 'Database connection failed.';
}

async function promptLine(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

function hasSecretUrlArg(args: readonly string[]): boolean {
  return args.some((arg) => /^postgres(ql)?:\/\//i.test(arg.trim()));
}

function printUsage(out: (line: string) => void): void {
  out('Usage: pnpm selfhost <command>');
  out('');
  out('Commands:');
  out('  setup [--docker]          Set up apps/edge-api/.env and prepare the database');
  out('  check                     Check settings, database connection, and tables');
  out('  recover [--vault <id>]    Create a 10-minute pairing code for an existing vault');
}

async function runSetup(args: readonly string[], io: Required<SelfhostIo>): Promise<number> {
  if (hasSecretUrlArg(args)) {
    io.stderr(
      'Do not pass a database URL on the command line, because other programs on this computer can see it. Run "pnpm selfhost setup" without it and paste it when asked.',
    );
    return 1;
  }

  const dockerMode = args.includes('--docker');
  let existingContent: string;
  try {
    existingContent = await readExistingEnvFile(io.envPath);
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : 'Could not read settings file.');
    return 1;
  }

  const existingValues = parseEnv(existingContent);
  const bootstrapSecret =
    existingValues.EDGE_BOOTSTRAP_SECRET?.trim() ||
    io.env.EDGE_BOOTSTRAP_SECRET?.trim() ||
    randomBytes(32).toString('base64url');
  if (bootstrapSecret.length < 32) {
    io.stderr(
      `EDGE_BOOTSTRAP_SECRET is shorter than 32 characters. Remove its value from ${io.envPath} and run this again to get a new one. Connected devices keep working.`,
    );
    return 1;
  }

  if (dockerMode) {
    const postgresPassword =
      existingValues.POSTGRES_PASSWORD?.trim() ||
      io.env.POSTGRES_PASSWORD?.trim() ||
      randomBytes(24).toString('hex');

    const merged = mergeEnv(existingContent, {
      EDGE_BOOTSTRAP_SECRET: bootstrapSecret,
      POSTGRES_PASSWORD: postgresPassword,
    });

    try {
      await writeEnvFileAtomic(io.envPath, merged);
    } catch (err) {
      io.stderr(err instanceof Error ? err.message : 'Could not write settings file.');
      return 1;
    }

    io.stdout(`Saved Docker settings to ${io.envPath}.`);
    io.stdout('Next, start the database and server:');
    io.stdout('  docker compose --env-file apps/edge-api/.env up -d --build');
    io.stdout('Then in the Pebble app, open Settings > Sync > Edge API.');
    io.stdout('Enter your server address and the EDGE_BOOTSTRAP_SECRET from that file.');
    return 0;
  }

  let caCert = existingValues.DATABASE_CA_CERT?.trim() || io.env.DATABASE_CA_CERT?.trim() || '';
  const caFile = existingValues.DATABASE_CA_FILE?.trim() || io.env.DATABASE_CA_FILE?.trim() || '';
  if (!caCert && caFile) {
    try {
      caCert = (await readFile(caFile, 'utf8')).trim();
    } catch {
      io.stderr(`Could not read DATABASE_CA_FILE at "${caFile}". Check that the file exists.`);
      return 1;
    }
  }

  let databaseUrl =
    existingValues.DATABASE_URL?.trim() || io.env.DATABASE_URL?.trim() || '';
  if (!databaseUrl) {
    if (!io.isTTY) {
      io.stderr(
        `DATABASE_URL is not set. Add DATABASE_URL=postgres://... to ${io.envPath} (or set it in your environment), then run "pnpm selfhost setup" again.`,
      );
      return 1;
    }
    io.stdout('Paste your Postgres connection string (DATABASE_URL).');
    io.stdout(
      'You can find it in your database provider Connect or Settings screen (for example Supabase: Connect -> Session pooler).',
    );
    databaseUrl = (await io.prompt('DATABASE_URL: ')).trim();
    if (!databaseUrl) {
      io.stderr('DATABASE_URL cannot be empty.');
      return 1;
    }
  }

  try {
    buildPgConfig(databaseUrl, caCert || undefined);
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : 'DATABASE_URL is not valid.');
    return 1;
  }

  const db = io.createDb(databaseUrl, caCert || undefined);
  try {
    await db.query('SELECT 1');
    await migrateDatabase(db);
  } catch (err) {
    io.stderr(explainDbError(err, databaseUrl));
    return 1;
  } finally {
    await db.close();
  }

  const merged = mergeEnv(existingContent, {
    DATABASE_URL: databaseUrl,
    ...(caCert ? { DATABASE_CA_CERT: caCert } : {}),
    EDGE_BOOTSTRAP_SECRET: bootstrapSecret,
  });

  try {
    await writeEnvFileAtomic(io.envPath, merged);
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : 'Could not write settings file.');
    return 1;
  }

  io.stdout(`Database is ready and settings are saved to ${io.envPath}.`);
  io.stdout('Next steps:');
  io.stdout('  1. Start the server: pnpm --filter @pebble/edge-api start');
  io.stdout('  2. In the Pebble app, open Settings > Sync > Edge API.');
  io.stdout('  3. Enter your server address and the EDGE_BOOTSTRAP_SECRET from your .env file.');
  return 0;
}

async function loadConfigForRead(io: Required<SelfhostIo>): Promise<Record<string, string | undefined>> {
  if (io.env === process.env && io.envPath === localEnvPath()) {
    loadLocalEnvFile();
    return process.env;
  }
  const existing = await readExistingEnvFile(io.envPath);
  return {
    ...parseEnv(existing),
    ...io.env,
  };
}

async function runCheck(io: Required<SelfhostIo>): Promise<number> {
  let envMap: Record<string, string | undefined>;
  try {
    envMap = await loadConfigForRead(io);
  } catch (err) {
    io.stdout(`Settings file: problem - ${err instanceof Error ? err.message : 'could not read file'}`);
    return 1;
  }

  const config = readServerConfig(envMap);
  let hasProblem = false;

  let urlValid = false;
  if (!config.databaseUrl) {
    io.stdout('DATABASE_URL: problem - not set. Run "pnpm selfhost setup".');
    hasProblem = true;
  } else {
    try {
      buildPgConfig(config.databaseUrl, config.caCert);
      io.stdout('DATABASE_URL: ok');
      urlValid = true;
    } catch {
      io.stdout('DATABASE_URL: problem - invalid format. Check DATABASE_URL in your .env file.');
      hasProblem = true;
    }
  }

  if (!config.bootstrapSecret || config.bootstrapSecret.length < 32) {
    io.stdout(
      'EDGE_BOOTSTRAP_SECRET: problem - missing or shorter than 32 characters. Run "pnpm selfhost setup".',
    );
    hasProblem = true;
  } else {
    io.stdout('EDGE_BOOTSTRAP_SECRET: ok');
  }

  if (!urlValid) {
    io.stdout('Database connection: problem - skipped because DATABASE_URL is not ready.');
    return 1;
  }

  const db = io.createDb(config.databaseUrl, config.caCert);
  try {
    try {
      await db.query('SELECT 1');
      io.stdout('Database connection: ok');
    } catch (err) {
      io.stdout(`Database connection: problem - ${explainDbError(err, config.databaseUrl)}`);
      return 1;
    }

    const rows = await db.query<{ name: string; rls: boolean }>(
      `SELECT c.relname AS name, c.relrowsecurity AS rls
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relkind = 'r'
         AND c.relname IN ('notes', 'note_updates', 'assets', 'edge_vaults', 'edge_devices', 'edge_pairing_codes')`,
    );

    const byName = new Map<string, boolean>();
    for (const row of rows) {
      byName.set(row.name, Boolean(row.rls));
    }

    for (const table of EXPECTED_TABLES) {
      const rls = byName.get(table);
      if (rls === undefined) {
        io.stdout(
          `Table ${table}: problem - missing. Run "pnpm --filter @pebble/edge-api migrate".`,
        );
        hasProblem = true;
      } else if (!rls) {
        io.stdout(
          `Table ${table}: problem - row level security is off. Run "pnpm --filter @pebble/edge-api migrate".`,
        );
        hasProblem = true;
      } else {
        io.stdout(`Table ${table}: ok`);
      }
    }
  } finally {
    await db.close();
  }

  return hasProblem ? 1 : 0;
}

type VaultSummaryRow = {
  vault_id: string;
  user_id: string;
  e2ee_enabled: boolean;
  active_devices: number;
  note_count: number;
  last_change: unknown;
};

function parseVaultFlag(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--vault') {
      return args[i + 1]?.trim();
    }
    if (arg?.startsWith('--vault=')) {
      return arg.slice('--vault='.length).trim();
    }
  }
  return undefined;
}

function formatTimestamp(val: unknown): string {
  if (val instanceof Date) {
    return val.toISOString();
  }
  return new Date(String(val)).toISOString();
}

export async function issueRecoveryCode(
  db: SqlExecutor,
  vault: { vault_id: string; user_id: string },
): Promise<{ code: string; expiresAt: string }> {
  const code = randomBase64Url(18);
  const codeHash = await sha256Hex(code);
  const expiresAt = new Date(Date.now() + PAIR_CODE_TTL_MS).toISOString();

  await db.query(
    `INSERT INTO edge_pairing_codes (code_hash, user_id, vault_id, expires_at)
     VALUES ($1, $2, $3, $4)`,
    [codeHash, vault.user_id, vault.vault_id, expiresAt],
  );

  return { code, expiresAt };
}

async function runRecover(args: readonly string[], io: Required<SelfhostIo>): Promise<number> {
  if (hasSecretUrlArg(args)) {
    io.stderr('Do not pass a database URL on the command line.');
    return 1;
  }

  let envMap: Record<string, string | undefined>;
  try {
    envMap = await loadConfigForRead(io);
  } catch (err) {
    io.stderr(err instanceof Error ? err.message : 'Could not read settings file.');
    return 1;
  }

  const config = readServerConfig(envMap);
  if (!config.databaseUrl) {
    io.stderr('DATABASE_URL is not set. Run "pnpm selfhost setup" first.');
    return 1;
  }

  const prefix = parseVaultFlag(args);
  const db = io.createDb(config.databaseUrl, config.caCert);
  try {
    let vaults: VaultSummaryRow[];
    try {
      vaults = await db.query<VaultSummaryRow>(
        `SELECT
           v.vault_id,
           v.user_id,
           v.e2ee_enabled,
           (SELECT COUNT(*)::int FROM edge_devices d WHERE d.vault_id = v.vault_id AND d.revoked_at IS NULL) AS active_devices,
           (SELECT COUNT(*)::int FROM notes n WHERE n.user_id = v.user_id AND n.deleted_at IS NULL) AS note_count,
           GREATEST(
             v.updated_at,
             COALESCE((SELECT MAX(n.updated_at) FROM notes n WHERE n.user_id = v.user_id), v.updated_at)
           ) AS last_change
         FROM edge_vaults v
         ORDER BY last_change DESC`,
      );
    } catch (err) {
      io.stderr(explainDbError(err, config.databaseUrl));
      return 1;
    }

    if (vaults.length === 0) {
      io.stderr('No vaults found in the database.');
      return 1;
    }

    let selected: VaultSummaryRow | undefined;
    if (prefix) {
      const lower = prefix.toLowerCase();
      const matches = vaults.filter((v) => v.vault_id.toLowerCase().startsWith(lower));
      if (matches.length === 0) {
        io.stderr(`No vault matches "${prefix}".`);
        return 1;
      }
      if (matches.length > 1) {
        io.stderr(`More than one vault starts with "${prefix}". Enter more characters.`);
        return 1;
      }
      selected = matches[0];
    } else {
      for (let i = 0; i < vaults.length; i++) {
        const v = vaults[i];
        if (!v) {
          continue;
        }
        io.stdout(
          `${i + 1}) ${v.vault_id.slice(0, 8)}  devices: ${Number(v.active_devices)}  notes: ${Number(v.note_count)}  last change: ${formatTimestamp(v.last_change)}`,
        );
      }

      if (vaults.length === 1) {
        selected = vaults[0];
      } else if (!io.isTTY) {
        io.stderr('Multiple vaults found. Re-run with --vault <first-8-chars>.');
        return 1;
      } else {
        const answer = (
          await io.prompt('Enter the number or first 8 characters of the vault: ')
        ).trim();
        const index = Number(answer);
        if (Number.isInteger(index) && index >= 1 && index <= vaults.length) {
          selected = vaults[index - 1];
        } else if (answer.length > 0) {
          const lower = answer.toLowerCase();
          const matches = vaults.filter((v) => v.vault_id.toLowerCase().startsWith(lower));
          if (matches.length === 1) {
            selected = matches[0];
          }
        }
        if (!selected) {
          io.stderr('Could not match a unique vault.');
          return 1;
        }
      }
    }

    if (!selected) {
      return 1;
    }

    const { code } = await issueRecoveryCode(db, selected);
    io.stdout(`Pairing code (expires in 10 minutes): ${code}`);
    io.stdout(
      'In the Pebble app on your new device, open Settings > Sync > Edge API, enter your server address, and paste this pairing code.',
    );
    if (selected.e2ee_enabled) {
      io.stdout(
        'This vault is encrypted. You will also need your encryption passphrase or recovery file to read your notes.',
      );
    }
    return 0;
  } finally {
    await db.close();
  }
}

export async function runSelfhostCli(
  argv: readonly string[],
  ioOverrides: SelfhostIo = {},
): Promise<number> {
  const io: Required<SelfhostIo> = {
    envPath: ioOverrides.envPath ?? localEnvPath(),
    env: ioOverrides.env ?? process.env,
    isTTY: ioOverrides.isTTY ?? Boolean(process.stdin.isTTY),
    prompt: ioOverrides.prompt ?? promptLine,
    stdout: ioOverrides.stdout ?? ((line: string) => console.log(line)),
    stderr: ioOverrides.stderr ?? ((line: string) => console.error(line)),
    createDb: ioOverrides.createDb ?? createPgPoolExecutor,
  };

  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    printUsage(io.stdout);
    return 0;
  }

  switch (cmd) {
    case 'setup':
      return runSetup(rest, io);
    case 'check':
      return runCheck(io);
    case 'recover':
      return runRecover(rest, io);
    default:
      io.stderr(`Unknown command: ${cmd}`);
      printUsage(io.stderr);
      return 1;
  }
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return existsSync(entry) && import.meta.url === pathToFileURL(realpathSync(entry)).href;
}

if (isDirectExecution()) {
  runSelfhostCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : 'Unexpected error');
      process.exitCode = 1;
    });
}
