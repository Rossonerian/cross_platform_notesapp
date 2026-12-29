import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { applyMigrations, type SqlExecutor, type SqlRow } from '../src/db.js';
import { loadMigrationSql, loadSupabaseSql } from '../src/migrate.js';

function createPgliteExecutor(pg: PGlite): SqlExecutor {
  const exec: SqlExecutor = {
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
  };
  return exec;
}

async function setupSupabaseAuthShim(pg: PGlite): Promise<void> {
  await pg.exec(`
    CREATE SCHEMA IF NOT EXISTS auth;
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
    END $$;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
    LANGUAGE sql STABLE AS $$
      SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;
    GRANT USAGE ON SCHEMA public TO anon, authenticated;
  `);
}

describe('Supabase RLS and table-owner isolation', () => {
  it('enforces per-user RLS policies in supabase.sql and blocks anon', async () => {
    const pg = new PGlite();
    const db = createPgliteExecutor(pg);
    await setupSupabaseAuthShim(pg);

    const supabaseSql = await loadSupabaseSql();
    // Apply twice to verify idempotency
    await applyMigrations(db, supabaseSql);
    await applyMigrations(db, supabaseSql);

    const userA = crypto.randomUUID();
    const userB = crypto.randomUUID();
    const noteA = crypto.randomUUID();
    const noteB = crypto.randomUUID();
    const updA = crypto.randomUUID();
    const assetA = crypto.randomUUID();

    // User A creates own note, update, and asset
    await pg.exec(`SET ROLE authenticated;`);
    await pg.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [userA]);

    await pg.query(
      `INSERT INTO notes (id, user_id, kind, title) VALUES ($1, $2, 'note', 'A note')`,
      [noteA, userA],
    );
    await pg.query(
      `INSERT INTO note_updates (client_update_id, note_id, user_id, client_id, payload)
       VALUES ($1, $2, $3, 'c1', $4)`,
      [updA, noteA, userA, new Uint8Array([1, 2, 3])],
    );
    await pg.query(
      `INSERT INTO assets (id, note_id, user_id, storage_key, mime_type, size_bytes)
       VALUES ($1, $2, $3, 'k1', 'text/plain', 3)`,
      [assetA, noteA, userA],
    );

    const ownNotes = await pg.query(`SELECT id FROM notes`);
    expect(ownNotes.rows).toHaveLength(1);

    // User B cannot read, update, delete, or insert into User A's rows
    await pg.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [userB]);

    expect((await pg.query(`SELECT id FROM notes`)).rows).toHaveLength(0);
    expect((await pg.query(`SELECT seq FROM note_updates`)).rows).toHaveLength(0);
    expect((await pg.query(`SELECT id FROM assets`)).rows).toHaveLength(0);

    const updRes = await pg.query(`UPDATE notes SET title = 'hacked' WHERE id = $1 RETURNING id`, [noteA]);
    expect(updRes.rows).toHaveLength(0);
    const delRes = await pg.query(`DELETE FROM notes WHERE id = $1 RETURNING id`, [noteA]);
    expect(delRes.rows).toHaveLength(0);

    await expect(
      pg.query(`INSERT INTO notes (id, user_id, kind, title) VALUES ($1, $2, 'note', 'spoof')`, [
        noteB,
        userA,
      ]),
    ).rejects.toThrow();

    // User B cannot attach an update or asset to User A's note even with user_id = userB
    await expect(
      pg.query(
        `INSERT INTO note_updates (client_update_id, note_id, user_id, client_id, payload)
         VALUES ($1, $2, $3, 'c2', $4)`,
        [crypto.randomUUID(), noteA, userB, new Uint8Array([9])],
      ),
    ).rejects.toThrow();
    await expect(
      pg.query(
        `INSERT INTO assets (id, note_id, user_id, storage_key, mime_type, size_bytes)
         VALUES ($1, $2, $3, 'k2', 'text/plain', 1)`,
        [crypto.randomUUID(), noteA, userB],
      ),
    ).rejects.toThrow();

    // User B can still write their own note
    await pg.query(
      `INSERT INTO notes (id, user_id, kind, title) VALUES ($1, $2, 'note', 'B note')`,
      [noteB, userB],
    );
    expect((await pg.query(`SELECT id FROM notes`)).rows).toHaveLength(1);

    // Someone who is not signed in cannot read the tables at all
    await pg.exec(`RESET ROLE; SET ROLE anon;`);
    for (const table of ['notes', 'note_updates', 'assets']) {
      await expect(pg.query(`SELECT * FROM ${table}`)).rejects.toThrow(/permission denied/);
    }

    await pg.exec(`RESET ROLE;`);
    await pg.close();
  });

  it('hides all six tables from authenticated when only schema.sql + auth.sql are applied', async () => {
    const pg = new PGlite();
    const db = createPgliteExecutor(pg);
    await setupSupabaseAuthShim(pg);

    const migrationSql = await loadMigrationSql();
    await applyMigrations(db, migrationSql);

    await pg.exec(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
      GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;
    `);

    const userA = crypto.randomUUID();
    const noteId = crypto.randomUUID();
    const vaultId = crypto.randomUUID();

    // Insert as table owner
    await pg.query(`INSERT INTO notes (id, user_id, kind) VALUES ($1, $2, 'note')`, [noteId, userA]);
    await pg.query(
      `INSERT INTO note_updates (client_update_id, note_id, user_id, client_id, payload)
       VALUES ($1, $2, $3, 'c1', $4)`,
      [crypto.randomUUID(), noteId, userA, new Uint8Array([1])],
    );
    await pg.query(
      `INSERT INTO assets (id, note_id, user_id, storage_key, mime_type, size_bytes)
       VALUES ($1, $2, $3, 'k', 'text/plain', 1)`,
      [crypto.randomUUID(), noteId, userA],
    );
    await pg.query(`INSERT INTO edge_vaults (vault_id, user_id) VALUES ($1, $2)`, [vaultId, userA]);
    await pg.query(
      `INSERT INTO edge_devices (id, user_id, vault_id, name, token_hash)
       VALUES ($1, $2, $3, 'dev', 'hash1')`,
      [crypto.randomUUID(), userA, vaultId],
    );
    await pg.query(
      `INSERT INTO edge_pairing_codes (code_hash, user_id, vault_id, expires_at)
       VALUES ('codehash1', $1, $2, NOW() + interval '10 minutes')`,
      [userA, vaultId],
    );

    // Owner sees rows
    expect((await pg.query(`SELECT id FROM notes`)).rows).toHaveLength(1);
    expect((await pg.query(`SELECT vault_id FROM edge_vaults`)).rows).toHaveLength(1);

    // authenticated sees nothing in any of the six tables
    await pg.exec(`SET ROLE authenticated;`);
    await pg.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [userA]);

    for (const table of [
      'notes',
      'note_updates',
      'assets',
      'edge_vaults',
      'edge_devices',
      'edge_pairing_codes',
    ]) {
      const res = await pg.query(`SELECT * FROM ${table}`);
      expect(res.rows).toHaveLength(0);
    }

    await pg.exec(`RESET ROLE;`);
    await pg.close();
  });
});
