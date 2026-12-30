CREATE TABLE IF NOT EXISTS edge_vaults (
  vault_id       TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  e2ee_enabled   BOOLEAN NOT NULL DEFAULT FALSE,
  kdf_salt       TEXT,
  kdf_iterations INTEGER,
  key_check      TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_edge_vaults_user ON edge_vaults (user_id);

CREATE TABLE IF NOT EXISTS edge_devices (
  id         UUID PRIMARY KEY,
  user_id    TEXT NOT NULL,
  vault_id   TEXT NOT NULL,
  name       TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_edge_devices_user ON edge_devices (user_id);

CREATE TABLE IF NOT EXISTS edge_pairing_codes (
  code_hash  TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  vault_id   TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);

-- Server connects as the table owner, which bypasses RLS
-- Enabling RLS without policies closes Supabase's public Data API
ALTER TABLE edge_vaults ENABLE ROW LEVEL SECURITY;
ALTER TABLE edge_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE edge_pairing_codes ENABLE ROW LEVEL SECURITY;
