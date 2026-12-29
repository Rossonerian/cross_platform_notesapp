import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** apps/edge-api/.env, seen from both src/ and dist/. PEBBLE_ENV_FILE overrides it. */
export function localEnvPath(): string {
  const override = process.env.PEBBLE_ENV_FILE?.trim();
  return override
    ? resolve(override)
    : resolve(dirname(fileURLToPath(import.meta.url)), '../.env');
}

/** Values already set in the environment win over the file. */
export function loadLocalEnvFile(): void {
  const path = localEnvPath();
  if (existsSync(path)) {
    process.loadEnvFile(path);
  }
}
