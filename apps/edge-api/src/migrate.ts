import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyMigrations, type SqlExecutor } from './db.js';

function findRepoRoot(startDir: string): string {
  let dir = startDir;
  while (true) {
    if (existsSync(resolve(dir, 'sql/schema.sql'))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      throw new Error('Could not locate sql/schema.sql in any parent directory');
    }
    dir = parent;
  }
}

const HERE = dirname(fileURLToPath(import.meta.url));

function getSqlPaths(): { schemaPath: string; authPath: string; supabasePath: string } {
  const repoRoot = findRepoRoot(HERE);
  return {
    schemaPath: resolve(repoRoot, 'sql/schema.sql'),
    authPath: resolve(repoRoot, 'apps/edge-api/sql/auth.sql'),
    supabasePath: resolve(repoRoot, 'sql/supabase.sql'),
  };
}

export async function loadMigrationSql(): Promise<[string, string]> {
  const { schemaPath, authPath } = getSqlPaths();
  const [schemaSql, authSql] = await Promise.all([
    readFile(schemaPath, 'utf8'),
    readFile(authPath, 'utf8'),
  ]);
  return [schemaSql, authSql];
}

export async function loadSupabaseSql(): Promise<[string, string]> {
  const { schemaPath, supabasePath } = getSqlPaths();
  const [schemaSql, supabaseSql] = await Promise.all([
    readFile(schemaPath, 'utf8'),
    readFile(supabasePath, 'utf8'),
  ]);
  return [schemaSql, supabaseSql];
}

export async function migrateDatabase(
  exec: SqlExecutor,
  opts?: { supabase?: boolean },
): Promise<void> {
  const sqlStatements = opts?.supabase
    ? await loadSupabaseSql()
    : await loadMigrationSql();
  await applyMigrations(exec, sqlStatements);
}
