import { Hono, type Context } from 'hono';
import type { SqlExecutor } from './db.js';

const MAX_E2EE_FIELD_BYTES = 1024;
const MAX_BATCH_SIZE = 500;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_DEFAULT_BODY_BYTES = 64 * 1024;
const MAX_PULL_PAGE_BYTES = 1_572_864;
const PULL_ROW_OVERHEAD_BYTES = 256;
export const PAIR_CODE_TTL_MS = 10 * 60 * 1000;
const PAIR_LIMIT_MAX_FAILURES = 20;
const PAIR_LIMIT_WINDOW_MS = 60_000;

const B64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const B64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
}

function bytesToBase64(b: Uint8Array): string {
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

function base64ToBytes(s: string): Uint8Array {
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

function pgHexToBytes(s: string): Uint8Array {
  const hex = s.slice(2);
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new Error('Invalid pg hex payload');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function byteaToBase64(val: unknown): string {
  if (val instanceof Uint8Array) {
    return bytesToBase64(val);
  }
  if (ArrayBuffer.isView(val)) {
    return bytesToBase64(new Uint8Array(val.buffer, val.byteOffset, val.byteLength));
  }
  if (typeof val === 'string' && val.startsWith('\\x')) {
    return bytesToBase64(pgHexToBytes(val));
  }
  throw new Error('Unexpected BYTEA column representation');
}

function toIso(val: unknown): string {
  if (val instanceof Date) {
    return val.toISOString();
  }
  return new Date(String(val)).toISOString();
}

function toDateOnly(val: unknown): string | undefined {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (val instanceof Date) {
    return val.toISOString().slice(0, 10);
  }
  return String(val).slice(0, 10);
}

const encoder = new TextEncoder();

async function sha256Bytes(input: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return new Uint8Array(digest);
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = await sha256Bytes(input);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

async function constantTimeEqualStrings(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([sha256Bytes(a), sha256Bytes(b)]);
  let diff = 0;
  for (let i = 0; i < da.length; i++) {
    diff |= (da[i] ?? 0) ^ (db[i] ?? 0);
  }
  return diff === 0;
}

export function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function parseCorsOrigins(raw?: readonly string[] | string): Set<string> {
  if (!raw) {
    return new Set();
  }
  const list = typeof raw === 'string' ? raw.split(',') : raw;
  return new Set(list.map((s) => s.trim()).filter((s) => s.length > 0));
}

class HttpRouteError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 503;
  readonly headers?: Record<string, string>;

  constructor(
    status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 503,
    message: string,
    headers?: Record<string, string>,
  ) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

export interface PairFailureLimiter {
  isLimited(nowMs: number): { limited: true; retryAfterSec: number } | { limited: false };
  recordFailure(nowMs: number): void;
}

export function createPairFailureLimiter(
  maxFailures = PAIR_LIMIT_MAX_FAILURES,
  windowMs = PAIR_LIMIT_WINDOW_MS,
): PairFailureLimiter {
  let windowStartMs = 0;
  let count = 0;

  return {
    isLimited(nowMs: number) {
      if (count === 0 || nowMs - windowStartMs >= windowMs) {
        return { limited: false };
      }
      if (count >= maxFailures) {
        const remainingMs = Math.max(1, windowMs - (nowMs - windowStartMs));
        return { limited: true, retryAfterSec: Math.ceil(remainingMs / 1000) };
      }
      return { limited: false };
    },
    recordFailure(nowMs: number) {
      if (count === 0 || nowMs - windowStartMs >= windowMs) {
        windowStartMs = nowMs;
        count = 1;
      } else {
        count += 1;
      }
    },
  };
}

interface AuthContext {
  deviceId: string;
  userId: string;
  vaultId: string;
}

interface PushDeltaInput {
  clientUpdateId: string;
  noteId: string;
  clientId: string;
  payloadB64: string;
  encrypted: boolean;
  isSnapshot?: boolean;
  compactUpToSeq?: number;
  createdAt?: string;
}

interface PushRegistryInput {
  id: string;
  kind: 'daily' | 'card' | 'note';
  dailyDate?: string;
  deletedAt: string | null;
  plainIndex?: {
    title: string;
    tags: string[];
    pinned: boolean;
    archived: boolean;
  } | null;
}

export interface EdgeAppDeps {
  db: SqlExecutor;
  bootstrapSecret?: string;
  corsOrigins?: readonly string[] | string;
  now?: () => Date;
  log?: (line: string) => void;
  pairLimiter?: PairFailureLimiter;
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function isValidNoteKind(v: unknown): v is 'daily' | 'card' | 'note' {
  return v === 'daily' || v === 'card' || v === 'note';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isUuid(v: unknown): v is string {
  return typeof v === 'string' && UUID_RE.test(v);
}

function hasNullByte(v: string): boolean {
  return v.includes('\0');
}

function tryDecodeBase64(s: string): Uint8Array | null {
  try {
    return base64ToBytes(s);
  } catch {
    return null;
  }
}

function isRealIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !ISO_DATE_RE.test(v)) {
    return false;
  }
  const year = Number(v.slice(0, 4));
  const month = Number(v.slice(5, 7));
  const day = Number(v.slice(8, 10));
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseOptionalDate(v: unknown): { ok: true; value: string | null } | { ok: false } {
  if (v === null || v === undefined) {
    return { ok: true, value: null };
  }
  if (typeof v !== 'string' || hasNullByte(v) || v.trim().length === 0) {
    return { ok: false };
  }
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) {
    return { ok: false };
  }
  return { ok: true, value: new Date(ms).toISOString() };
}

function isValidPlainIndex(
  v: unknown,
): v is { title: string; tags: string[]; pinned: boolean; archived: boolean } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    return false;
  }
  const pi = v as Record<string, unknown>;
  return (
    typeof pi.title === 'string' &&
    !hasNullByte(pi.title) &&
    Array.isArray(pi.tags) &&
    pi.tags.every((t) => typeof t === 'string' && !hasNullByte(t)) &&
    typeof pi.pinned === 'boolean' &&
    typeof pi.archived === 'boolean'
  );
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

async function readBodyWithLimit(
  c: Context,
  maxBytes: number,
  tooLargeMessage: string,
): Promise<string> {
  const contentLengthHeader = c.req.header('Content-Length');
  if (contentLengthHeader) {
    const declaredLen = Number(contentLengthHeader);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      throw new HttpRouteError(413, tooLargeMessage);
    }
  }

  const bodyStream = c.req.raw.body;
  if (!bodyStream) {
    return '';
  }

  const reader = bodyStream.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new HttpRouteError(413, tooLargeMessage);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return utf8Decoder.decode(combined);
}

async function readJsonBody<T>(c: Context, maxBytes = MAX_DEFAULT_BODY_BYTES): Promise<T> {
  const rawText = await readBodyWithLimit(
    c,
    maxBytes,
    'Request body exceeds 64 KiB limit',
  );
  try {
    return JSON.parse(rawText) as T;
  } catch {
    throw new HttpRouteError(400, 'Invalid JSON body');
  }
}

function format5xxError(err: unknown): string {
  const name = err instanceof Error ? err.constructor.name || err.name : 'UnknownError';
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) {
      return `${name}:${code}`;
    }
  }
  return name;
}

function applySecurityHeaders(headers: Headers, reqId: string): void {
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Request-Id', reqId);
}

export function createEdgeApp(deps: EdgeAppDeps): Hono {
  const app = new Hono();
  const allowedOrigins = parseCorsOrigins(deps.corsOrigins);
  const nowFn = deps.now ?? (() => new Date());
  const logFn = deps.log ?? ((line: string) => console.log(line));
  const pairLimiter = deps.pairLimiter ?? createPairFailureLimiter();
  const requestErrors = new WeakMap<Request, unknown>();

  // Fail-closed CORS: omit Access-Control-Allow-Origin when corsOrigins is empty/unset or origin is not allowlisted.
  app.use('*', async (c, next) => {
    const reqId = crypto.randomUUID();
    const startMs = Date.now();
    const origin = c.req.header('Origin');
    const isAllowed = Boolean(origin && allowedOrigins.has(origin));

    try {
      if (c.req.method === 'OPTIONS') {
        if (isAllowed && origin) {
          c.header('Access-Control-Allow-Origin', origin);
          c.header('Vary', 'Origin');
          c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
          c.header(
            'Access-Control-Allow-Headers',
            'Content-Type, Authorization, X-Bootstrap-Secret',
          );
        }
        return c.body(null, 204);
      }

      await next();

      if (isAllowed && origin) {
        c.res.headers.set('Access-Control-Allow-Origin', origin);
        c.res.headers.set('Vary', 'Origin');
        c.res.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
        c.res.headers.set(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, X-Bootstrap-Secret',
        );
      }
    } finally {
      if (c.res) {
        applySecurityHeaders(c.res.headers, reqId);
        const status = c.res.status;
        const routePath = c.req.routePath;
        const route =
          status === 404 && (!routePath || routePath === '*' || routePath === '/*')
            ? 'unmatched'
            : routePath || 'unmatched';
        const capturedErr = requestErrors.get(c.req.raw);
        const logEntry: {
          ts: string;
          reqId: string;
          method: string;
          route: string;
          status: number;
          ms: number;
          err?: string;
        } = {
          ts: nowFn().toISOString(),
          reqId,
          method: c.req.method,
          route,
          status,
          ms: Math.max(0, Date.now() - startMs),
          ...(status >= 500 && capturedErr !== undefined
            ? { err: format5xxError(capturedErr) }
            : {}),
        };
        logFn(JSON.stringify(logEntry));
      }
    }
  });

  app.onError((err, c) => {
    requestErrors.set(c.req.raw, err);
    if (err instanceof HttpRouteError) {
      if (err.headers) {
        for (const [k, v] of Object.entries(err.headers)) {
          c.header(k, v);
        }
      }
      return c.json({ error: err.message }, err.status);
    }
    return c.json({ error: 'Internal server error' }, 500);
  });

  async function authenticateBearer(c: Context): Promise<AuthContext | null> {
    const authHeader = c.req.header('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return null;
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return null;
    }
    const tokenHash = await sha256Hex(token);
    const rows = await deps.db.query<{
      id: string;
      user_id: string;
      vault_id: string;
    }>(
      `SELECT id, user_id, vault_id
       FROM edge_devices
       WHERE token_hash = $1 AND revoked_at IS NULL
       LIMIT 1`,
      [tokenHash],
    );
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      deviceId: row.id,
      userId: row.user_id,
      vaultId: row.vault_id,
    };
  }

  async function requireAuth(c: Context): Promise<AuthContext> {
    const auth = await authenticateBearer(c);
    if (!auth) {
      throw new HttpRouteError(401, 'Unauthorized');
    }
    return auth;
  }

  app.get('/v1/health', async (c) => {
    await deps.db.query('SELECT 1');
    return c.json({ ok: true });
  });

  app.post('/v1/pair/create', async (c) => {
    const authHeader = c.req.header('Authorization');
    const code = randomBase64Url(18);
    const codeHash = await sha256Hex(code);
    const expiresAt = new Date(nowFn().getTime() + PAIR_CODE_TTL_MS).toISOString();

    if (authHeader) {
      const auth = await requireAuth(c);
      await deps.db.query(
        `INSERT INTO edge_pairing_codes (code_hash, user_id, vault_id, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [codeHash, auth.userId, auth.vaultId, expiresAt],
      );
      return c.json({ code, vaultId: auth.vaultId, expiresAt });
    }

    const limitState = pairLimiter.isLimited(nowFn().getTime());
    if (limitState.limited) {
      throw new HttpRouteError(429, 'Too many failed pairing attempts', {
        'Retry-After': String(limitState.retryAfterSec),
      });
    }

    const bootstrapSecret = deps.bootstrapSecret?.trim() ?? '';
    if (bootstrapSecret.length < 32) {
      throw new HttpRouteError(503, 'EDGE_BOOTSTRAP_SECRET must be at least 32 characters');
    }

    const providedSecret = c.req.header('X-Bootstrap-Secret') ?? '';
    if (!providedSecret || !(await constantTimeEqualStrings(providedSecret, bootstrapSecret))) {
      pairLimiter.recordFailure(nowFn().getTime());
      throw new HttpRouteError(401, 'Invalid bootstrap secret');
    }

    let requestedVaultId: string | undefined;
    const rawBody = await readBodyWithLimit(
      c,
      MAX_DEFAULT_BODY_BYTES,
      'Request body exceeds 64 KiB limit',
    );
    if (rawBody.trim().length > 0) {
      try {
        const body = JSON.parse(rawBody) as { vaultId?: unknown };
        if (body && body.vaultId !== undefined) {
          if (!isNonEmptyString(body.vaultId)) {
            throw new HttpRouteError(400, 'Invalid vaultId');
          }
          requestedVaultId = body.vaultId.trim();
        }
      } catch (err) {
        if (err instanceof HttpRouteError) {
          throw err;
        }
        // Ignore malformed optional body for bootstrap
      }
    }

    const vaultId = requestedVaultId ?? crypto.randomUUID();
    const userId = vaultId;

    await deps.db.transaction(async (tx) => {
      const inserted = await tx.query<{ vault_id: string }>(
        `INSERT INTO edge_vaults (vault_id, user_id)
         VALUES ($1, $2)
         ON CONFLICT (vault_id) DO NOTHING
         RETURNING vault_id`,
        [vaultId, userId],
      );
      if (inserted.length === 0) {
        throw new HttpRouteError(409, 'Vault already exists');
      }

      await tx.query(
        `INSERT INTO edge_pairing_codes (code_hash, user_id, vault_id, expires_at)
         VALUES ($1, $2, $3, $4)`,
        [codeHash, userId, vaultId, expiresAt],
      );
    });

    return c.json({ code, vaultId, expiresAt });
  });

  app.post('/v1/pair/claim', async (c) => {
    const limitState = pairLimiter.isLimited(nowFn().getTime());
    if (limitState.limited) {
      throw new HttpRouteError(429, 'Too many failed pairing attempts', {
        'Retry-After': String(limitState.retryAfterSec),
      });
    }

    const body = await readJsonBody<{ code?: unknown; deviceName?: unknown }>(c);

    if (!isNonEmptyString(body.code) || !isNonEmptyString(body.deviceName)) {
      throw new HttpRouteError(400, 'code and deviceName are required');
    }

    const codeHash = await sha256Hex(body.code.trim());
    const deviceName = body.deviceName.trim();
    const deviceId = crypto.randomUUID();
    const token = randomBase64Url(32);
    const tokenHash = await sha256Hex(token);
    const nowIso = nowFn().toISOString();

    const result = await deps.db.transaction(async (tx) => {
      const claimed = await tx.query<{ user_id: string; vault_id: string }>(
        `UPDATE edge_pairing_codes
         SET used_at = $2
         WHERE code_hash = $1 AND used_at IS NULL AND expires_at > $2
         RETURNING user_id, vault_id`,
        [codeHash, nowIso],
      );
      const claimRow = claimed[0];
      if (!claimRow) {
        pairLimiter.recordFailure(nowFn().getTime());
        throw new HttpRouteError(401, 'Invalid or expired pairing code');
      }

      await tx.query(
        `INSERT INTO edge_devices (id, user_id, vault_id, name, token_hash)
         VALUES ($1, $2, $3, $4, $5)`,
        [deviceId, claimRow.user_id, claimRow.vault_id, deviceName, tokenHash],
      );

      const vaults = await tx.query<{
        e2ee_enabled: boolean;
        kdf_salt: string | null;
        kdf_iterations: number | null;
        key_check: string | null;
      }>(
        `SELECT e2ee_enabled, kdf_salt, kdf_iterations, key_check
         FROM edge_vaults
         WHERE vault_id = $1 AND user_id = $2
         LIMIT 1`,
        [claimRow.vault_id, claimRow.user_id],
      );
      const v = vaults[0];

      return {
        token,
        deviceId,
        vaultId: claimRow.vault_id,
        e2ee: {
          enabled: Boolean(v?.e2ee_enabled),
          kdfSalt: v?.kdf_salt ?? null,
          kdfIterations: v?.kdf_iterations !== null && v?.kdf_iterations !== undefined ? Number(v.kdf_iterations) : null,
          keyCheck: v?.key_check ?? null,
        },
      };
    });

    return c.json(result);
  });

  app.get('/v1/pair/devices', async (c) => {
    const auth = await requireAuth(c);
    const rows = await deps.db.query<{
      id: string;
      name: string;
      created_at: unknown;
      revoked_at: unknown;
    }>(
      `SELECT id, name, created_at, revoked_at
       FROM edge_devices
       WHERE user_id = $1
       ORDER BY created_at ASC`,
      [auth.userId],
    );

    return c.json({
      devices: rows.map((row) => ({
        id: row.id,
        name: row.name,
        createdAt: toIso(row.created_at),
        revokedAt: row.revoked_at ? toIso(row.revoked_at) : null,
      })),
    });
  });

  app.post('/v1/pair/revoke', async (c) => {
    const auth = await requireAuth(c);
    const body = await readJsonBody<{ deviceId?: unknown }>(c);
    if (!isNonEmptyString(body.deviceId)) {
      throw new HttpRouteError(400, 'deviceId is required');
    }
    if (!isUuid(body.deviceId.trim())) {
      throw new HttpRouteError(400, 'deviceId must be a UUID');
    }

    const updated = await deps.db.query<{ id: string }>(
      `UPDATE edge_devices
       SET revoked_at = NOW()
       WHERE id = $1 AND user_id = $2
       RETURNING id`,
      [body.deviceId.trim(), auth.userId],
    );
    if (updated.length === 0) {
      throw new HttpRouteError(404, 'Device not found');
    }

    return c.json({ ok: true });
  });

  app.get('/v1/vault', async (c) => {
    const auth = await requireAuth(c);
    const rows = await deps.db.query<{
      vault_id: string;
      e2ee_enabled: boolean;
      kdf_salt: string | null;
      kdf_iterations: number | null;
      key_check: string | null;
    }>(
      `SELECT vault_id, e2ee_enabled, kdf_salt, kdf_iterations, key_check
       FROM edge_vaults
       WHERE vault_id = $1 AND user_id = $2
       LIMIT 1`,
      [auth.vaultId, auth.userId],
    );
    const v = rows[0];
    if (!v) {
      throw new HttpRouteError(404, 'Vault not found');
    }

    return c.json({
      vaultId: v.vault_id,
      e2ee: {
        enabled: Boolean(v.e2ee_enabled),
        kdfSalt: v.kdf_salt ?? null,
        kdfIterations: v.kdf_iterations !== null && v.kdf_iterations !== undefined ? Number(v.kdf_iterations) : null,
        keyCheck: v.key_check ?? null,
      },
    });
  });

  app.put('/v1/vault/e2ee', async (c) => {
    const auth = await requireAuth(c);
    const body = await readJsonBody<{
      enabled?: unknown;
      kdfSalt?: unknown;
      kdfIterations?: unknown;
      keyCheck?: unknown;
    }>(c);

    if (typeof body.enabled !== 'boolean') {
      throw new HttpRouteError(400, 'enabled boolean is required');
    }
    const enabled = body.enabled;
    let kdfSalt: string | null = null;
    let kdfIterations: number | null = null;
    let keyCheck: string | null = null;

    if (enabled) {
      if (
        typeof body.kdfSalt !== 'string' ||
        typeof body.keyCheck !== 'string' ||
        typeof body.kdfIterations !== 'number' ||
        !Number.isInteger(body.kdfIterations) ||
        body.kdfIterations < 600_000 ||
        body.kdfIterations > 5_000_000
      ) {
        throw new HttpRouteError(
          400,
          'kdfSalt, kdfIterations (600000-5000000), and keyCheck are required when enabling E2EE',
        );
      }
      const saltBytes = tryDecodeBase64(body.kdfSalt);
      const keyCheckBytes = tryDecodeBase64(body.keyCheck);
      if (
        !saltBytes ||
        saltBytes.length < 16 ||
        saltBytes.length > MAX_E2EE_FIELD_BYTES ||
        !keyCheckBytes ||
        keyCheckBytes.length === 0 ||
        keyCheckBytes.length > MAX_E2EE_FIELD_BYTES
      ) {
        throw new HttpRouteError(
          400,
          'kdfSalt must decode to at least 16 bytes and keyCheck must be non-empty valid base64',
        );
      }
      kdfSalt = body.kdfSalt;
      kdfIterations = body.kdfIterations;
      keyCheck = body.keyCheck;
    }

    await deps.db.transaction(async (tx) => {
      const existing = await tx.query<{
        e2ee_enabled: boolean;
        kdf_salt: string | null;
        kdf_iterations: number | null;
        key_check: string | null;
      }>(
        `SELECT e2ee_enabled, kdf_salt, kdf_iterations, key_check
         FROM edge_vaults
         WHERE vault_id = $1 AND user_id = $2
         FOR UPDATE`,
        [auth.vaultId, auth.userId],
      );
      const row = existing[0];
      if (!row) {
        throw new HttpRouteError(404, 'Vault not found');
      }
      if (row.e2ee_enabled && !enabled) {
        throw new HttpRouteError(409, 'E2EE downgrade is not permitted');
      }
      if (row.e2ee_enabled && enabled) {
        const sameIterations =
          row.kdf_iterations !== null &&
          row.kdf_iterations !== undefined &&
          Number(row.kdf_iterations) === kdfIterations;
        if (row.kdf_salt === kdfSalt && sameIterations && row.key_check === keyCheck) {
          return;
        }
        throw new HttpRouteError(409, 'Encryption is already on for this vault');
      }

      await tx.query(
        `UPDATE edge_vaults
         SET e2ee_enabled = $1,
             kdf_salt = $2,
             kdf_iterations = $3,
             key_check = $4,
             updated_at = NOW()
         WHERE vault_id = $5 AND user_id = $6`,
        [enabled, kdfSalt, kdfIterations, keyCheck, auth.vaultId, auth.userId],
      );
    });

    return c.json({ ok: true });
  });

  app.get('/v1/sync/pull', async (c) => {
    const auth = await requireAuth(c);
    const sinceRaw = c.req.query('sinceSeq') ?? '0';
    const sinceSeq = Number(sinceRaw);
    if (!Number.isInteger(sinceSeq) || sinceSeq < 0) {
      throw new HttpRouteError(400, 'Invalid sinceSeq');
    }

    const updateRows = await deps.db.query<{
      seq: unknown;
      client_update_id: string;
      note_id: string;
      client_id: string;
      payload: unknown;
      encrypted: boolean;
      is_snapshot: boolean;
      created_at: unknown;
    }>(
      `SELECT seq, client_update_id, note_id, client_id, payload, encrypted, is_snapshot, created_at
       FROM note_updates
       WHERE user_id = $1 AND seq > $2
       ORDER BY seq ASC
       LIMIT $3`,
      [auth.userId, sinceSeq, MAX_BATCH_SIZE + 1],
    );

    const truncatedByCount = updateRows.length > MAX_BATCH_SIZE;
    const candidateRows = truncatedByCount ? updateRows.slice(0, MAX_BATCH_SIZE) : updateRows;

    const updates: Array<{
      seq: number;
      clientUpdateId: string;
      noteId: string;
      clientId: string;
      payloadB64: string;
      encrypted: boolean;
      isSnapshot: boolean;
      createdAt: string;
    }> = [];
    let approxBytes = 64;
    let truncatedBySize = false;

    for (const row of candidateRows) {
      const payloadB64 = byteaToBase64(row.payload);
      const rowBytes = payloadB64.length + PULL_ROW_OVERHEAD_BYTES;
      if (updates.length > 0 && approxBytes + rowBytes > MAX_PULL_PAGE_BYTES) {
        truncatedBySize = true;
        break;
      }
      updates.push({
        seq: Number(row.seq),
        clientUpdateId: row.client_update_id,
        noteId: row.note_id,
        clientId: row.client_id,
        payloadB64,
        encrypted: Boolean(row.encrypted),
        isSnapshot: Boolean(row.is_snapshot),
        createdAt: toIso(row.created_at),
      });
      approxBytes += rowBytes;
    }

    const hasMore = truncatedByCount || truncatedBySize;

    let registry: Array<{
      id: string;
      kind: 'daily' | 'card' | 'note';
      dailyDate?: string;
      deletedAt: string | null;
      plainIndex?: {
        title: string;
        tags: string[];
        pinned: boolean;
        archived: boolean;
      };
    }> = [];

    if (!hasMore) {
      const noteRows = await deps.db.query<{
        id: string;
        kind: 'daily' | 'card' | 'note';
        daily_date: unknown;
        title: string | null;
        tags: string[] | null;
        pinned: boolean | null;
        archived: boolean | null;
        deleted_at: unknown;
      }>(
        `SELECT id, kind, daily_date, title, tags, pinned, archived, deleted_at
         FROM notes
         WHERE user_id = $1
         ORDER BY updated_at ASC`,
        [auth.userId],
      );

      registry = noteRows.map((row) => {
        const dailyDate = toDateOnly(row.daily_date);
        const hasPlain =
          row.title !== null ||
          (Array.isArray(row.tags) && row.tags.length > 0) ||
          row.pinned !== null ||
          row.archived !== null;
        return {
          id: row.id,
          kind: row.kind,
          ...(dailyDate ? { dailyDate } : {}),
          deletedAt: row.deleted_at ? toIso(row.deleted_at) : null,
          ...(hasPlain
            ? {
                plainIndex: {
                  title: row.title ?? '',
                  tags: Array.isArray(row.tags) ? row.tags : [],
                  pinned: Boolean(row.pinned),
                  archived: Boolean(row.archived),
                },
              }
            : {}),
        };
      });
    }

    // Derive latestSeq from the same read as the returned rows: an edit committed
    // between two separate reads would otherwise advance latestSeq and be skipped forever.
    const latestSeq =
      updates.length > 0 ? (updates[updates.length - 1]?.seq ?? sinceSeq) : sinceSeq;

    return c.json({
      updates,
      registry,
      latestSeq,
      hasMore,
    });
  });

  app.post('/v1/sync/push', async (c) => {
    const auth = await requireAuth(c);

    const rawText = await readBodyWithLimit(
      c,
      MAX_BODY_BYTES,
      'Request body exceeds 2 MiB limit',
    );

    let body: { updates?: unknown; registry?: unknown };
    try {
      body = JSON.parse(rawText) as { updates?: unknown; registry?: unknown };
    } catch {
      throw new HttpRouteError(400, 'Invalid JSON body');
    }

    if (!Array.isArray(body.updates) || !Array.isArray(body.registry)) {
      throw new HttpRouteError(400, 'updates and registry arrays are required');
    }

    if (body.updates.length > MAX_BATCH_SIZE || body.registry.length > MAX_BATCH_SIZE) {
      throw new HttpRouteError(400, 'updates and registry batches must not exceed 500 items');
    }

    const updates = body.updates as PushDeltaInput[];
    const registry = body.registry as PushRegistryInput[];

    for (const entry of registry) {
      if (!entry || !isNonEmptyString(entry.id) || !isValidNoteKind(entry.kind)) {
        throw new HttpRouteError(400, 'Invalid registry entry');
      }
    }

    for (const delta of updates) {
      if (
        !delta ||
        !isNonEmptyString(delta.clientUpdateId) ||
        !isNonEmptyString(delta.noteId) ||
        !isNonEmptyString(delta.clientId) ||
        typeof delta.payloadB64 !== 'string' ||
        typeof delta.encrypted !== 'boolean'
      ) {
        throw new HttpRouteError(400, 'Invalid update delta');
      }
    }

    const result = await deps.db.transaction(async (tx) => {
      const vaultRows = await tx.query<{ e2ee_enabled: boolean }>(
        `SELECT e2ee_enabled
         FROM edge_vaults
         WHERE vault_id = $1 AND user_id = $2
         FOR UPDATE`,
        [auth.vaultId, auth.userId],
      );
      const vaultRow = vaultRows[0];
      if (!vaultRow) {
        throw new HttpRouteError(404, 'Vault not found');
      }
      const e2eeEnabled = Boolean(vaultRow.e2ee_enabled);

      if (e2eeEnabled) {
        for (const delta of updates) {
          if (!delta.encrypted) {
            throw new HttpRouteError(409, 'Unencrypted updates are rejected when E2EE is enabled');
          }
        }
        for (const entry of registry) {
          if (entry.plainIndex !== undefined && entry.plainIndex !== null) {
            throw new HttpRouteError(409, 'plainIndex is rejected when E2EE is enabled');
          }
        }
      }

      // Keyed by lower-case id, because Postgres treats both spellings as one UUID.
      const rejectedMap = new Map<
        string,
        { noteId: string; reason: 'invalid' | 'unknown_note' }
      >();
      const reject = (noteId: string, reason: 'invalid' | 'unknown_note'): void => {
        rejectedMap.set(noteId.toLowerCase(), { noteId, reason });
      };
      const isRejected = (noteId: string): boolean => rejectedMap.has(noteId.toLowerCase());

      for (const entry of registry) {
        const validId = isUuid(entry.id) && !hasNullByte(entry.id);
        const validDaily =
          entry.dailyDate === undefined ||
          entry.dailyDate === null ||
          isRealIsoDate(entry.dailyDate);
        const validDeleted = parseOptionalDate(entry.deletedAt).ok;
        const validPlain =
          entry.plainIndex === undefined ||
          entry.plainIndex === null ||
          isValidPlainIndex(entry.plainIndex);

        if (!validId || !validDaily || !validDeleted || !validPlain) {
          reject(entry.id, 'invalid');
        }
      }

      for (const delta of updates) {
        const validNoteId = isUuid(delta.noteId) && !hasNullByte(delta.noteId);
        const validUpdateId = isUuid(delta.clientUpdateId) && !hasNullByte(delta.clientUpdateId);
        const validClientId = !hasNullByte(delta.clientId);
        const validCreatedAt =
          delta.createdAt === undefined ||
          (typeof delta.createdAt === 'string' && !hasNullByte(delta.createdAt));
        const validPayload =
          !hasNullByte(delta.payloadB64) && tryDecodeBase64(delta.payloadB64) !== null;

        if (!validNoteId || !validUpdateId || !validClientId || !validCreatedAt || !validPayload) {
          reject(delta.noteId, 'invalid');
        }
      }

      const validRegistry = registry.filter((entry) => !isRejected(entry.id));
      const validUpdates = updates.filter((delta) => !isRejected(delta.noteId));

      // De-duplicate registry entries by id (last one wins) for ON CONFLICT DO UPDATE.
      const regById = new Map<string, PushRegistryInput>();
      for (const entry of validRegistry) {
        regById.set(entry.id.toLowerCase(), entry);
      }
      const dedupedRegistry = Array.from(regById.values());

      if (dedupedRegistry.length > 0) {
        const distinctDailyDates = [
          ...new Set(
            dedupedRegistry
              .map((e) => e.dailyDate)
              .filter((d): d is string => typeof d === 'string'),
          ),
        ];

        const dateOwnerInDb = new Map<string, string>();
        if (distinctDailyDates.length > 0) {
          const dateRows = await tx.query<{ id: string; daily_date: unknown }>(
            `SELECT id, daily_date
             FROM notes
             WHERE user_id = $1 AND daily_date = ANY($2::date[])`,
            [auth.userId, distinctDailyDates],
          );
          for (const row of dateRows) {
            const d = toDateOnly(row.daily_date);
            if (d) {
              dateOwnerInDb.set(d, row.id.toLowerCase());
            }
          }
        }

        const claimedDatesInPush = new Map<string, string>();
        const registryPayload = dedupedRegistry.map((entry) => {
          let resolvedDailyDate: string | null = null;
          if (entry.dailyDate) {
            const dbOwner = dateOwnerInDb.get(entry.dailyDate);
            const pushOwner = claimedDatesInPush.get(entry.dailyDate);
            if (
              (dbOwner === undefined || dbOwner === entry.id.toLowerCase()) &&
              (pushOwner === undefined || pushOwner === entry.id)
            ) {
              resolvedDailyDate = entry.dailyDate;
              claimedDatesInPush.set(entry.dailyDate, entry.id);
            }
          }
          const plain = entry.plainIndex ?? null;
          const parsedDeletedAt = parseOptionalDate(entry.deletedAt);
          return {
            id: entry.id,
            kind: entry.kind,
            daily_date: resolvedDailyDate,
            title: plain ? plain.title : null,
            tags: plain ? plain.tags : [],
            pinned: plain ? plain.pinned : null,
            archived: plain ? plain.archived : null,
            deleted_at: parsedDeletedAt.ok ? parsedDeletedAt.value : null,
          };
        });

        const upserted = await tx.query<{ id: string }>(
          `INSERT INTO notes (id, user_id, kind, daily_date, title, tags, pinned, archived, deleted_at, updated_at)
           SELECT
             r.id,
             $2,
             r.kind,
             r.daily_date,
             r.title,
             COALESCE(
               (SELECT array_agg(t) FROM jsonb_array_elements_text(r.tags) AS t),
               '{}'::text[]
             ),
             r.pinned,
             r.archived,
             r.deleted_at,
             NOW()
           FROM jsonb_to_recordset($1::text::jsonb) AS r(
             id uuid,
             kind text,
             daily_date date,
             title text,
             tags jsonb,
             pinned boolean,
             archived boolean,
             deleted_at timestamptz
           )
           ON CONFLICT (id) DO UPDATE SET
             kind = EXCLUDED.kind,
             daily_date = EXCLUDED.daily_date,
             title = EXCLUDED.title,
             tags = EXCLUDED.tags,
             pinned = EXCLUDED.pinned,
             archived = EXCLUDED.archived,
             deleted_at = EXCLUDED.deleted_at,
             updated_at = NOW()
           WHERE notes.user_id = EXCLUDED.user_id
           RETURNING id`,
          [JSON.stringify(registryPayload), auth.userId],
        );

        if (upserted.length !== registryPayload.length) {
          throw new HttpRouteError(403, 'Forbidden note ownership conflict');
        }
      }

      const distinctNoteIds = [...new Set(validUpdates.map((u) => u.noteId))];
      const ownedNoteIds = new Set<string>();
      if (distinctNoteIds.length > 0) {
        const noteRows = await tx.query<{ id: string; user_id: string }>(
          `SELECT id, user_id
           FROM notes
           WHERE id = ANY($1::uuid[])`,
          [distinctNoteIds],
        );
        for (const row of noteRows) {
          if (row.user_id !== auth.userId) {
            throw new HttpRouteError(403, 'Forbidden or missing note in updates');
          }
          ownedNoteIds.add(row.id.toLowerCase());
        }
        for (const noteId of distinctNoteIds) {
          if (!ownedNoteIds.has(noteId.toLowerCase()) && !isRejected(noteId)) {
            reject(noteId, 'unknown_note');
          }
        }
      }

      const acceptedUpdates = validUpdates.filter((u) => ownedNoteIds.has(u.noteId.toLowerCase()));
      const ackIds: string[] = [];

      if (acceptedUpdates.length > 0) {
        const updatesPayload = acceptedUpdates.map((delta, pos) => ({
          pos,
          client_update_id: delta.clientUpdateId,
          note_id: delta.noteId,
          client_id: delta.clientId,
          payload_b64: delta.payloadB64,
          encrypted: delta.encrypted,
          is_snapshot: Boolean(delta.isSnapshot),
        }));

        const insertedRows = await tx.query<{
          client_update_id: string;
          note_id: string;
          seq: unknown;
        }>(
          `INSERT INTO note_updates (client_update_id, note_id, user_id, client_id, payload, encrypted, is_snapshot)
           SELECT
             u.client_update_id,
             u.note_id,
             $2,
             u.client_id,
             decode(u.payload_b64, 'base64'),
             u.encrypted,
             u.is_snapshot
           FROM jsonb_to_recordset($1::text::jsonb) AS u(
             pos integer,
             client_update_id uuid,
             note_id uuid,
             client_id text,
             payload_b64 text,
             encrypted boolean,
             is_snapshot boolean
           )
           ORDER BY u.pos ASC
           ON CONFLICT (client_update_id) DO NOTHING
           RETURNING client_update_id, note_id, seq`,
          [JSON.stringify(updatesPayload), auth.userId],
        );

        const insertedMap = new Map<string, { noteId: string; seq: number }>();
        for (const row of insertedRows) {
          insertedMap.set(row.client_update_id.toLowerCase(), {
            noteId: row.note_id,
            seq: Number(row.seq),
          });
        }

        const skippedUpdateIds = [
          ...new Set(
            acceptedUpdates
              .map((u) => u.clientUpdateId)
              .filter((id) => !insertedMap.has(id.toLowerCase())),
          ),
        ];

        if (skippedUpdateIds.length > 0) {
          const existingRows = await tx.query<{ client_update_id: string; user_id: string }>(
            `SELECT client_update_id, user_id
             FROM note_updates
             WHERE client_update_id = ANY($1::uuid[])`,
            [skippedUpdateIds],
          );
          for (const row of existingRows) {
            if (row.user_id !== auth.userId) {
              throw new HttpRouteError(403, 'Forbidden clientUpdateId conflict');
            }
          }
        }

        for (const delta of acceptedUpdates) {
          ackIds.push(delta.clientUpdateId);
        }

        const compactions: Array<{ note_id: string; compact_up_to_seq: number; new_seq: number }> = [];
        for (const delta of acceptedUpdates) {
          const ins = insertedMap.get(delta.clientUpdateId.toLowerCase());
          if (
            ins &&
            delta.isSnapshot &&
            delta.compactUpToSeq !== undefined &&
            Number.isSafeInteger(delta.compactUpToSeq)
          ) {
            compactions.push({
              note_id: delta.noteId,
              compact_up_to_seq: delta.compactUpToSeq,
              new_seq: ins.seq,
            });
          }
        }

        if (compactions.length > 0) {
          await tx.query(
            `DELETE FROM note_updates AS nu
             USING jsonb_to_recordset($1::text::jsonb) AS c(
               note_id uuid,
               compact_up_to_seq bigint,
               new_seq bigint
             )
             WHERE nu.user_id = $2
               AND nu.note_id = c.note_id
               AND nu.seq <= c.compact_up_to_seq
               AND nu.seq < c.new_seq`,
            [JSON.stringify(compactions), auth.userId],
          );
        }
      }

      const maxRows = await tx.query<{ latest_seq: unknown }>(
        `SELECT COALESCE(MAX(seq), 0) AS latest_seq
         FROM note_updates
         WHERE user_id = $1`,
        [auth.userId],
      );
      const latestSeq = Number(maxRows[0]?.latest_seq ?? 0);
      const rejected = [...rejectedMap.values()];

      return { ackIds, latestSeq, rejected };
    });

    return c.json(result);
  });

  return app;
}
