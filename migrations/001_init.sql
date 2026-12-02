CREATE TABLE IF NOT EXISTS accounts (
  id          TEXT PRIMARY KEY,               -- e.g. "personal", "business"
  label       TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'personal' CHECK (kind IN ('personal','business')),
  phone       TEXT,
  policy      JSONB NOT NULL DEFAULT '{"mode":"read_only"}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Baileys auth state (creds + signal keys), one row per key
CREATE TABLE IF NOT EXISTS wa_auth (
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  category    TEXT NOT NULL,
  key_id      TEXT NOT NULL,
  value       TEXT NOT NULL,
  PRIMARY KEY (account_id, category, key_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGSERIAL PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  account_id  TEXT,
  tool        TEXT NOT NULL,
  args        JSONB,
  outcome     TEXT NOT NULL,                  -- ok | error | denied
  detail      TEXT
);
CREATE INDEX IF NOT EXISTS audit_log_at_idx ON audit_log (at DESC);
