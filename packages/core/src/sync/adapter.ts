export type SyncStatus =
  | 'disabled'
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'locked'
  | 'error';

export interface E2eeMeta {
  enabled: boolean;
  kdfSalt: string | null;
  kdfIterations: number | null;
  keyCheck: string | null;
}

export interface VaultInfo {
  vaultId: string;
  e2ee: E2eeMeta;
}

export interface EdgeDeviceInfo {
  id: string;
  name: string;
  createdAt: string;
  revokedAt: string | null;
}

export interface EdgePairApi {
  bootstrapCreate(
    bootstrapSecret: string,
    vaultId?: string,
  ): Promise<{ code: string; vaultId: string; expiresAt: string }>;
  createPairCode(): Promise<{ code: string; vaultId: string; expiresAt: string }>;
  claimPairCode(
    code: string,
    deviceName: string,
  ): Promise<{ token: string; deviceId: string; vaultId: string; e2ee: E2eeMeta }>;
  listDevices(): Promise<EdgeDeviceInfo[]>;
  revokeDevice(deviceId: string): Promise<void>;
  getVault(): Promise<VaultInfo>;
  setVaultE2ee(meta: E2eeMeta): Promise<void>;
}

export interface VaultMetaAdapter {
  getVault(): Promise<VaultInfo>;
  setVaultE2ee(meta: E2eeMeta): Promise<void>;
}

const ALLOWED_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Validates that a remote sync URL uses HTTPS, except for loopback
 * localhost/127.0.0.1/[::1] URLs allowed for local development and tests.
 * Returns the normalized URL without trailing slash.
 */
export function validateEdgeUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Sync server URL is required');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid sync server URL: ${rawUrl}`);
  }

  if (parsed.protocol === 'https:') {
    return parsed.toString().replace(/\/+$/, '');
  }

  if (parsed.protocol === 'http:' && ALLOWED_HTTP_HOSTS.has(parsed.hostname)) {
    return parsed.toString().replace(/\/+$/, '');
  }

  throw new Error(
    `Insecure sync server URL (${parsed.protocol}//${parsed.hostname}): HTTPS is required except for localhost`,
  );
}
