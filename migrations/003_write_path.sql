-- Phase 3 (PR1): foundations for the safe write path. Additive only; nothing sends yet.
-- Rollback: DROP TABLE drafts; DROP TABLE app_settings;

-- Global switches (e.g. sends_paused). A row's absence means the safe default.
CREATE TABLE IF NOT EXISTS app_settings (
  key         TEXT PRIMARY KEY,
  value       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO app_settings(key, value) VALUES ('sends_paused', 'false') ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS drafts (
  id               BIGSERIAL PRIMARY KEY,
  account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  chat_jid         TEXT NOT NULL,
  text             TEXT NOT NULL,
  reply_to         TEXT,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
                     ('draft','approved','queued','sent','failed','delivery_unknown','cancelled')),
  created_by       TEXT NOT NULL DEFAULT 'mcp',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  approved_at      TIMESTAMPTZ,
  sent_at          TIMESTAMPTZ,
  idempotency_key  TEXT NOT NULL UNIQUE DEFAULT gen_random_uuid()::text,
  wa_msg_id        TEXT
);
CREATE INDEX IF NOT EXISTS drafts_account_status_idx ON drafts (account_id, status, created_at DESC);
