import { pool } from "../db/pool.js";

/** Same text to more than this many different chats in an hour is refused (looks like spam). */
export const MAX_SAME_TEXT_CHATS_PER_HOUR = 3;
/** A sent message with no server ack after this long is marked delivery_unknown. */
export const ACK_TIMEOUT_MS = 5 * 60_000;

export interface QueuedDraft {
  id: string;
  account_id: string;
  chat_jid: string;
  text: string;
  reply_to: string | null;
}

/** On startup: anything left 'sending' by a crash may or may not have gone out. Never retry it. */
export async function recoverInterrupted(): Promise<number> {
  const r = await pool.query(
    "UPDATE drafts SET status='delivery_unknown', error='interrupted while sending (not retried)' " +
      "WHERE status='sending'",
  );
  return r.rowCount ?? 0;
}

/** Accounts that have something queued, oldest first. */
export async function accountsWithQueue(): Promise<string[]> {
  const { rows } = await pool.query(
    "SELECT account_id FROM drafts WHERE status='queued' GROUP BY account_id ORDER BY min(approved_at)",
  );
  return rows.map((r) => r.account_id as string);
}

export async function nextQueued(account: string): Promise<QueuedDraft | undefined> {
  const { rows } = await pool.query(
    "SELECT id,account_id,chat_jid,text,reply_to FROM drafts WHERE account_id=$1 AND status='queued' " +
      "ORDER BY approved_at, id LIMIT 1",
    [account],
  );
  return rows[0];
}

/** Sends started in the last hour and day (anything that may have reached WhatsApp counts). */
export async function sendCounts(account: string): Promise<{ hour: number; day: number }> {
  const { rows } = await pool.query(
    "SELECT count(*) FILTER (WHERE sending_at > now() - interval '1 hour')::int AS hour, " +
      "count(*) FILTER (WHERE sending_at > now() - interval '1 day')::int AS day " +
      "FROM drafts WHERE account_id=$1 AND sending_at IS NOT NULL",
    [account],
  );
  return rows[0];
}

/** How many other chats got this exact text from this account in the last hour. */
export async function sameTextChats(account: string, chatJid: string, text: string) {
  const { rows } = await pool.query(
    "SELECT count(DISTINCT chat_jid)::int AS n FROM drafts WHERE account_id=$1 AND text=$2 " +
      "AND chat_jid<>$3 AND sending_at > now() - interval '1 hour'",
    [account, text, chatJid],
  );
  return rows[0].n as number;
}

/** Atomically take a queued draft. False if something else (cancel, another worker) got there first. */
export async function claim(id: string): Promise<boolean> {
  const r = await pool.query(
    "UPDATE drafts SET status='sending', sending_at=now() WHERE id=$1 AND status='queued'",
    [id],
  );
  return r.rowCount === 1;
}

export async function markSent(id: string, waMsgId: string | undefined) {
  await pool.query(
    "UPDATE drafts SET status='sent', sent_at=now(), wa_msg_id=$2 WHERE id=$1 AND status='sending'",
    [id, waMsgId ?? null],
  );
}

/** Refused before anything reached WhatsApp: safe to say it was not sent. */
export async function markFailed(id: string, reason: string) {
  await pool.query(
    "UPDATE drafts SET status='failed', error=$2 WHERE id=$1 AND status IN ('queued','sending')",
    [id, reason],
  );
}

/** The send call itself errored: it may or may not have gone out. Never retried. */
export async function markUnknown(id: string, reason: string) {
  await pool.query(
    "UPDATE drafts SET status='delivery_unknown', error=$2 WHERE id=$1 AND status='sending'",
    [id, reason],
  );
}

/** Key of the message being replied to, if we have it. */
export async function quotedKey(account: string, chatJid: string, msgId: string) {
  const { rows } = await pool.query(
    "SELECT id, from_me, sender_jid, text FROM messages WHERE account_id=$1 AND chat_jid=$2 AND id=$3",
    [account, chatJid, msgId],
  );
  return rows[0] as
    { id: string; from_me: boolean; sender_jid: string | null; text: string | null } | undefined;
}

/** WhatsApp receipt statuses (proto.WebMessageInfo.Status). */
const SERVER_ACK = 2;
const DELIVERY_ACK = 3;

/** Record receipts for messages we sent. Unknown ids are ignored. */
export async function recordReceipts(
  account: string,
  updates: {
    key: { id?: string | null; fromMe?: boolean | null };
    update: { status?: number | null };
  }[],
) {
  for (const u of updates) {
    const id = u.key?.id;
    const st = u.update?.status;
    if (!id || !u.key.fromMe || typeof st !== "number" || st < SERVER_ACK) continue;
    await pool.query(
      "UPDATE drafts SET acked_at=COALESCE(acked_at,now()), " +
        "delivered_at=CASE WHEN $3 THEN COALESCE(delivered_at,now()) ELSE delivered_at END, " +
        "status=CASE WHEN status='delivery_unknown' AND error LIKE 'no server ack%' THEN 'sent' ELSE status END " +
        "WHERE account_id=$1 AND wa_msg_id=$2",
      [account, id, st >= DELIVERY_ACK],
    );
  }
}

/** Sent messages WhatsApp never acknowledged: flag them for a human to check. */
export async function flagUnacked(timeoutMs = ACK_TIMEOUT_MS): Promise<number> {
  const r = await pool.query(
    "UPDATE drafts SET status='delivery_unknown', error='no server ack within timeout (not retried)' " +
      "WHERE status='sent' AND acked_at IS NULL AND sent_at < now() - make_interval(secs => $1)",
    [timeoutMs / 1000],
  );
  return r.rowCount ?? 0;
}
