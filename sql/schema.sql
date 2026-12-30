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

-- Server connects as the table owner, which bypasses RLS
-- Enabling RLS without policies closes Supabase's public Data API
ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE assets ENABLE ROW LEVEL SECURITY;
