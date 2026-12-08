# Phase 3 plan: safe write path (draft → human confirm → paced send)

Status: **approved 2026-12-08, build in progress.** Phase 2 is code-complete and deployed. The test number has not passed its
live read-path test yet: WhatsApp is blocking new linked devices on it, so pairing is waiting for that to lift.

## Goal

Claude can **propose** WhatsApp messages, but a message leaves the phone only after **a human approves it**
and it passes the account's policy. Sends go through a slow, capped queue, so wa-mcp never behaves like a spam bot.

## The one design decision that matters: who confirms?

If the AI can call `confirm_draft` itself, the approval is fake: a prompt-injected message could get the AI
to draft _and_ confirm. Approval must happen through a channel the AI can't operate.

| Option                     | How it works                                                                                                                                 | Verdict                                                                 |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **A. MCP elicitation**     | The server asks the MCP client to show _the user_ a Yes/No form with the exact text and recipient. The AI never sees the form or the answer. | **Recommended.** Clean, no extra UI, supported by Claude Code.          |
| B. Approval web page       | The draft gets a link to a token-protected page; you tap Approve.                                                                            | Good fallback; it's really the start of P5's dashboard.                 |
| C. Code sent to your phone | The server sends a code to your "note to self" chat, and you type it back.                                                                   | Avoid: the AI can read chats, so we'd have to hide it from it. Fragile. |

Plan: ship **A**, and refuse to send if the client doesn't support elicitation (fail closed). Add **B** in P5.

## Scope (in)

1. **Policy modes** in `accounts.policy`: `read_only` (default) → `draft_only` → `confirm_send`. The mode can
   only change through an admin tool that also needs elicitation approval, or by editing the DB directly.
   Plus a per-account **recipient allowlist** (who may be messaged) and a global **pause** kill switch.
2. **Drafts table** (migration 003): `id, account_id, chat_jid, text, reply_to, status
(draft|approved|queued|sent|failed|delivery_unknown|cancelled), created_by, approved_at, idempotency_key, wa_msg_id`.
3. **Tools:** `create_draft`, `list_drafts`, `edit_draft`, `cancel_draft`, `send_draft` (triggers elicitation),
   `pause` / `resume`, `set_policy` (elicitation-gated).
4. **Send queue + pacing:** one worker loop per account, random 8–30s jitter between sends, a per-hour cap
   (e.g. 20) and a daily cap, a "typing…" presence before sending, and text only (no media, no groups). Rate
   limits live in policy, so they can be tightened without a deploy.
5. **Safety rails:** no sending to numbers the account has never chatted with (blocks cold outreach), no
   identical text to more than 3 chats per hour, and sends stop automatically if `restricted`/`logged_out`.
6. **Delivery tracking:** record the WhatsApp message id and update status from receipts. Mark
   `delivery_unknown` if there's no ack within a few minutes, and **never auto-retry** a send (avoids duplicates).
7. **Audit:** every draft and send is logged (recipient + text _length_, not the text itself).
8. **Small P2 fix carried in:** `pair_account` returns a scannable PNG image, not terminal art.

## Out of scope (later phases)

Scheduled sends and digests (P4), the dashboard and approval page (P5), groups, media and business auto-reply (P6).

## Build order (one PR each, all behind policy, so deploys change nothing until you flip a flag)

1. Migration 003 + policy model + kill switch + PNG QR fix.
2. Draft CRUD tools (no sending possible yet).
3. Elicitation approval + `send_draft` → queue (sending works only for `confirm_send` accounts).
4. Pacing worker, receipts, `delivery_unknown`, plus the integration tests in SDLC §4 (fake socket).

## Rollout (ban-aware)

1. All PRs merged with the test account still `read_only`. Smoke-test drafting only.
2. After the test number has had about 2 weeks of normal human use: switch it to `confirm_send`, with the
   allowlist set to 1–2 of your own other numbers. Send ≤5 messages/day for a week.
3. Only then consider a real account, starting in `draft_only`.

## Acceptance criteria

- The AI cannot send without a human "Yes" in the elicitation form (test: the AI-only path is denied and audited).
- `read_only` and `draft_only` accounts can never send, even with a forged tool call.
- The queue respects jitter and caps, and pause stops it within one cycle.
- No message text in logs or `audit_log`.
- All tests pass in CI (unit + DB + fake-socket integration).

## Decisions (approved 2026-12-08)

1. Approval method: **A (MCP elicitation)**, failing closed; B (approval page) comes with P5.
2. Starting caps: **20/hour, 50/day**, known contacts only.
3. No sending to groups in P3.
