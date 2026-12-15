-- Phase 3 (PR4): the paced send worker and delivery tracking.
-- 'sending' = claimed by the worker, outcome not yet known. A crash leaves it there; on restart it
-- becomes 'delivery_unknown' and is never retried, so nobody gets a message twice.
-- Rollback: revert the CHECK to migration 003's list and drop the four columns.
ALTER TABLE drafts DROP CONSTRAINT IF EXISTS drafts_status_check;
ALTER TABLE drafts ADD CONSTRAINT drafts_status_check CHECK (status IN
  ('draft','approved','queued','sending','sent','failed','delivery_unknown','cancelled'));
ALTER TABLE drafts
  ADD COLUMN IF NOT EXISTS sending_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS acked_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS error        TEXT;
CREATE INDEX IF NOT EXISTS drafts_wa_msg_idx ON drafts (account_id, wa_msg_id) WHERE wa_msg_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS drafts_sending_at_idx ON drafts (account_id, sending_at) WHERE sending_at IS NOT NULL;
