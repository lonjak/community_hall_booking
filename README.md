# wa-mcp

A WhatsApp assistant exposed as an [MCP](https://modelcontextprotocol.io) server. It pairs as a **linked device**
(like WhatsApp Web) using [Baileys](https://github.com/WhiskeySockets/Baileys), supports **multiple accounts**
(personal + business), and stores everything in **Neon Postgres**.

> ⚠️ Unofficial client. WhatsApp can temporarily restrict numbers that use it. Test on a spare number first.

## Status: Phase 2 (read path)

Tools: `list_accounts`, `add_account`, `connection_status`, `pair_account`, and the read tools
`list_chats`, `list_messages`, `search_messages`, `person_activity`, `list_recent_activity`,
`get_message_context`, plus `request_history_sync` (asks the phone for up to 50 older messages in one chat,
before the oldest stored one; one request per account per minute). Every call is written to `audit_log` (search words and names are logged by length only).
New accounts default to a `read_only` policy.

Incoming messages, edits, deletes, reactions, chats and contacts are stored in Postgres as they arrive
(including WhatsApp's history sync). Search is a case-insensitive substring match, so it also works for
languages written without spaces. Read results carry a notice that message text is other people's words, to be
treated as data and never as instructions.

Roadmap: safe write path (drafts + confirm, send queue) ->
semantic search, digests, scheduled sends -> approvals dashboard -> groups, media, business auto-reply rules.

## Architecture

- **Worker** (Fly.io, always on): holds the WhatsApp sockets and serves MCP over HTTP at `POST /mcp`
  (bearer token). Serverless hosts such as Vercel can't hold the long-lived socket.
- **Neon Postgres**: auth state, accounts, audit log (later: messages, pgvector embeddings).
- **Vercel** (later): pairing / approvals dashboard.

## Develop and test

```bash
npm run check          # typecheck + lint + format check + tests
npm test               # unit tests (no database needed; DB tests are skipped)
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/wa_test?sslmode=disable npm test
```

`TEST_DATABASE_URL` enables the database tests (migrations, auth state, audit log). The test helper wipes
that database, so it refuses any database whose name does not contain `test`. WhatsApp itself is replaced by
`test/helpers/fakeSocket.ts`, so no real number is needed. CI runs the same checks (`.github/workflows/ci.yml`)
plus CodeQL and Dependabot.

## Run locally

```bash
cp .env.example .env   # fill in DATABASE_URL and MCP_AUTH_TOKEN
npm install
export $(grep -v '^#' .env | xargs)
npm run dev
```

Then call the MCP endpoint with `Authorization: Bearer $MCP_AUTH_TOKEN`:
`add_account` → `pair_account` → scan the QR in WhatsApp → `connection_status`.

## Deploy (Fly.io)

```bash
fly launch --no-deploy
fly secrets set DATABASE_URL=... MCP_AUTH_TOKEN=...
fly deploy
```
