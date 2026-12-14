import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyMigrations, type SqlExecutor } from './db.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const EDGE_API_ROOT = resolve(HERE, '..');
const REPO_ROOT = resolve(EDGE_API_ROOT, '../..');

export async function loadMigrationSql(): Promise<[string, string]> {
  const schemaPath = resolve(REPO_ROOT, 'sql/schema.sql');
  const authPath = resolve(EDGE_API_ROOT, 'sql/auth.sql');
  const [schemaSql, authSql] = await Promise.all([
    readFile(schemaPath, 'utf8'),
    readFile(authPath, 'utf8'),
  ]);
  return [schemaSql, authSql];
}

export async function migrateDatabase(exec: SqlExecutor): Promise<void> {
  const sqlStatements = await loadMigrationSql();
  await applyMigrations(exec, sqlStatements);
}
