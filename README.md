# wa-mcp

A WhatsApp assistant exposed as an [MCP](https://modelcontextprotocol.io) server. It pairs as a **linked device**
(like WhatsApp Web) using [Baileys](https://github.com/WhiskeySockets/Baileys), supports **multiple accounts**
(personal + business), and stores everything in **Neon Postgres**.

> ⚠️ Unofficial client. WhatsApp can temporarily restrict numbers that use it. Test on a spare number first.

## Status: Phase 1 (foundation)

Tools: `list_accounts`, `add_account`, `connection_status`, `pair_account`. Every call is written to `audit_log`.
New accounts default to a `read_only` policy.

Roadmap: read path (ingest, list/search) → safe write path (drafts + confirm, send queue) →
semantic search, digests, scheduled sends → approvals dashboard → groups, media, business auto-reply rules.

## Architecture

- **Worker** (Fly.io, always on): holds the WhatsApp sockets and serves MCP over HTTP at `POST /mcp`
  (bearer token). Serverless hosts such as Vercel can't hold the long-lived socket.
- **Neon Postgres**: auth state, accounts, audit log (later: messages, pgvector embeddings).
- **Vercel** (later): pairing / approvals dashboard.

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
