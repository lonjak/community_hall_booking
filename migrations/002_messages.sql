-- Phase 2: message store for the read path. Everything is scoped by account_id.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS chats (
  account_id       TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  jid              TEXT NOT NULL,
  name             TEXT,
  is_group         BOOLEAN NOT NULL DEFAULT FALSE,
  last_message_at  TIMESTAMPTZ,
  last_from_me     BOOLEAN,
  PRIMARY KEY (account_id, jid)
);
CREATE INDEX IF NOT EXISTS chats_recent_idx ON chats (account_id, last_message_at DESC NULLS LAST);

CREATE TABLE IF NOT EXISTS contacts (
  account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id          TEXT NOT NULL,              -- jid or lid as WhatsApp reports it
  jid         TEXT,
  lid         TEXT,
  name        TEXT,                       -- name saved on the owner's phone
  notify      TEXT,                       -- name the contact set for themselves
  PRIMARY KEY (account_id, id)
);

CREATE TABLE IF NOT EXISTS messages (
  account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  chat_jid     TEXT NOT NULL,
  id           TEXT NOT NULL,
  sender_jid   TEXT,                      -- NULL when the owner sent it
  from_me      BOOLEAN NOT NULL,
  ts           TIMESTAMPTZ NOT NULL,
  kind         TEXT NOT NULL,             -- text, image, video, audio, voice, document, sticker, location, contact, poll, other
  text         TEXT,
  quoted_id    TEXT,
  mentioned    TEXT[] NOT NULL DEFAULT '{}',
  media        JSONB,                     -- mimetype, file name, size: no file bytes
  edited_at    TIMESTAMPTZ,
  deleted_at   TIMESTAMPTZ,               -- deleted for everyone; text is kept until retention rules exist
  PRIMARY KEY (account_id, chat_jid, id)
);
CREATE INDEX IF NOT EXISTS messages_chat_ts_idx   ON messages (account_id, chat_jid, ts DESC);
CREATE INDEX IF NOT EXISTS messages_sender_ts_idx ON messages (account_id, sender_jid, ts DESC);
CREATE INDEX IF NOT EXISTS messages_ts_idx        ON messages (account_id, ts DESC);
CREATE INDEX IF NOT EXISTS messages_text_trgm_idx ON messages USING gin (text gin_trgm_ops);

CREATE TABLE IF NOT EXISTS message_reactions (
  account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  chat_jid     TEXT NOT NULL,
  message_id   TEXT NOT NULL,
  reactor_jid  TEXT NOT NULL,             -- 'me' for the owner
  emoji        TEXT NOT NULL,
  ts           TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, chat_jid, message_id, reactor_jid)
);
