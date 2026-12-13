CREATE TABLE IF NOT EXISTS notes (
  id           UUID PRIMARY KEY,
  user_id      TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('daily','card','note')),
  daily_date   DATE,
  -- plaintext index; NULL/empty when the vault is E2EE  [v2]
  title        TEXT,
  tags         TEXT[] NOT NULL DEFAULT '{}',
  pinned       BOOLEAN,
  archived     BOOLEAN,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_notes_user_updated ON notes (user_id, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_user_daily ON notes (user_id, daily_date) WHERE daily_date IS NOT NULL;

CREATE TABLE IF NOT EXISTS note_updates (
  seq              BIGSERIAL PRIMARY KEY,
  client_update_id UUID NOT NULL UNIQUE,
  note_id          UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL,
  client_id        TEXT NOT NULL,
  payload          BYTEA NOT NULL,
  encrypted        BOOLEAN NOT NULL DEFAULT FALSE,
  is_snapshot      BOOLEAN NOT NULL DEFAULT FALSE,   -- [v2] compaction marker
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_updates_user_seq ON note_updates (user_id, seq);
CREATE INDEX IF NOT EXISTS idx_updates_note_seq ON note_updates (note_id, seq);

CREATE TABLE IF NOT EXISTS assets (
  id UUID PRIMARY KEY,
  note_id UUID NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL, storage_key TEXT NOT NULL, mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Supabase RLS (uncomment when deploying to Supabase)
-- ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
-- CREATE POLICY notes_owner ON notes FOR ALL USING (user_id = auth.uid()::text) WITH CHECK (user_id = auth.uid()::text);
-- ALTER TABLE note_updates ENABLE ROW LEVEL SECURITY;
-- CREATE POLICY note_updates_owner ON note_updates FOR ALL USING (user_id = auth.uid()::text) WITH CHECK (user_id = auth.uid()::text);
-- ALTER TABLE assets ENABLE ROW LEVEL SECURITY;
-- CREATE POLICY assets_owner ON assets FOR ALL USING (user_id = auth.uid()::text) WITH CHECK (user_id = auth.uid()::text);
