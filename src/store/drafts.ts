import { pool } from "../db/pool.js";
import { canDraft, canSend, isGroupJid, parsePolicy } from "../policy.js";

export const MAX_DRAFT_CHARS = 4000;
const EDITABLE = "('draft')";

export interface Draft {
  id: string;
  account_id: string;
  chat_jid: string;
  text: string;
  reply_to: string | null;
  status: string;
  created_at: Date;
}

/** Throws unless this account's policy allows drafting to this chat. */
export async function assertCanDraft(account: string, chatJid: string) {
  const { rows } = await pool.query("SELECT policy FROM accounts WHERE id=$1", [account]);
  if (!rows.length) throw new Error(`Unknown account '${account}'.`);
  const policy = parsePolicy(rows[0].policy);
  if (!canDraft(policy)) {
    throw new Error(`Account '${account}' is ${policy.mode}: drafting is not allowed.`);
  }
  if (isGroupJid(chatJid)) throw new Error("Group chats cannot be messaged in this phase.");
  if (policy.allowlist.includes(chatJid)) return;
  // Known contact = the owner has written in this chat before. Blocks cold outreach.
  const known = await pool.query(
    "SELECT 1 FROM messages WHERE account_id=$1 AND chat_jid=$2 AND from_me LIMIT 1",
    [account, chatJid],
  );
  if (!known.rowCount) {
    throw new Error("Only chats you have written in before (or allowlisted chats) can get drafts.");
  }
}

function checkText(text: string) {
  if (!text.trim()) throw new Error("Draft text is empty.");
  if (text.length > MAX_DRAFT_CHARS)
    throw new Error(`Draft text is over ${MAX_DRAFT_CHARS} characters.`);
}

export async function createDraft(
  account: string,
  chatJid: string,
  text: string,
  replyTo?: string,
): Promise<Draft> {
  checkText(text);
  await assertCanDraft(account, chatJid);
  const { rows } = await pool.query(
    "INSERT INTO drafts(account_id,chat_jid,text,reply_to) VALUES($1,$2,$3,$4) RETURNING *",
    [account, chatJid, text, replyTo ?? null],
  );
  return rows[0];
}

export async function listDrafts(account: string, status?: string, limit = 30): Promise<Draft[]> {
  const { rows } = await pool.query(
    "SELECT id,account_id,chat_jid,text,reply_to,status,created_at FROM drafts " +
      "WHERE account_id=$1 AND ($2::text IS NULL OR status=$2) ORDER BY created_at DESC LIMIT $3",
    [account, status ?? null, limit],
  );
  return rows;
}

export async function editDraft(account: string, id: string, text: string): Promise<Draft> {
  checkText(text);
  const { rows } = await pool.query(
    `UPDATE drafts SET text=$3 WHERE account_id=$1 AND id=$2 AND status IN ${EDITABLE} RETURNING *`,
    [account, id, text],
  );
  if (!rows.length) throw new Error(`Draft ${id} not found or no longer editable.`);
  return rows[0];
}

export async function cancelDraft(account: string, id: string): Promise<Draft> {
  const { rows } = await pool.query(
    "UPDATE drafts SET status='cancelled' WHERE account_id=$1 AND id=$2 " +
      "AND status IN ('draft','approved') RETURNING *",
    [account, id],
  );
  if (!rows.length) throw new Error(`Draft ${id} not found or can no longer be cancelled.`);
  return rows[0];
}

export type ApproveResult = "queued" | "declined";

/**
 * Human approval of a draft: re-checks every rule, shows the exact text and recipient, and moves the
 * draft to 'queued' only if the human says yes and nothing changed meanwhile. Queued is not sent: the
 * paced send worker (step 4) is the only thing that sends.
 */
export async function approveDraft(
  account: string,
  id: string,
  ask: (message: string) => Promise<boolean>,
  paused: () => Promise<boolean>,
): Promise<ApproveResult> {
  const { rows } = await pool.query(
    "SELECT d.chat_jid, d.text, d.status, a.policy, c.name FROM drafts d " +
      "JOIN accounts a ON a.id=d.account_id " +
      "LEFT JOIN chats c ON c.account_id=d.account_id AND c.jid=d.chat_jid " +
      "WHERE d.account_id=$1 AND d.id=$2",
    [account, id],
  );
  const draft = rows[0];
  if (!draft) throw new Error(`Draft ${id} not found.`);
  if (draft.status !== "draft")
    throw new Error(`Draft ${id} is ${draft.status}, not awaiting approval.`);
  if (!canSend(parsePolicy(draft.policy))) {
    throw new Error(`Account '${account}' is not in confirm_send mode: sending is not allowed.`);
  }
  if (await paused()) throw new Error("Sends are paused. Nothing was queued.");
  await assertCanDraft(account, draft.chat_jid);

  const to = draft.name ? `${draft.name} (${draft.chat_jid})` : draft.chat_jid;
  const yes = await ask(
    `Send this WhatsApp message?\n\nFrom account: ${account}\nTo: ${to}\n\n` +
      `----- message -----\n${draft.text}\n-------------------`,
  );
  if (!yes) return "declined";

  const done = await pool.query(
    "UPDATE drafts SET status='queued', approved_at=now() " +
      "WHERE account_id=$1 AND id=$2 AND status='draft' AND text=$3",
    [account, id, draft.text],
  );
  if (!done.rowCount)
    throw new Error("The draft changed while it was being approved. Nothing was queued.");
  return "queued";
}
