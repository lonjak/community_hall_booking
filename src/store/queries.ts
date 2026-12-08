import { pool } from "../db/pool.js";

export const MAX_TEXT = 1500;

export interface Page {
  limit: number;
  page: number;
}
const off = (p: Page) => p.page * p.limit;
const like = (s: string) => `%${s.replace(/[\\%_]/g, "\\$&")}%`;

const MSG_COLS = `
  m.id, m.chat_jid, COALESCE(ch.name, m.chat_jid) AS chat_name, (ch.is_group IS TRUE) AS is_group,
  m.from_me, m.sender_jid,
  CASE WHEN m.from_me THEN 'me' ELSE COALESCE(ct.name, ct.notify, m.sender_jid) END AS sender_name,
  m.ts, m.kind, left(m.text, ${MAX_TEXT}) AS text, (length(m.text) > ${MAX_TEXT}) AS truncated,
  m.quoted_id, m.edited_at, m.deleted_at, m.media`;
const MSG_FROM = `
  FROM messages m
  LEFT JOIN chats ch ON ch.account_id=m.account_id AND ch.jid=m.chat_jid
  LEFT JOIN contacts ct ON ct.account_id=m.account_id AND ct.id=m.sender_jid`;

/** The account to use: the one named, or the only one configured. */
export async function resolveAccount(account?: string): Promise<string> {
  if (account) {
    const r = await pool.query("SELECT id FROM accounts WHERE id=$1", [account]);
    if (!r.rowCount) throw new Error(`Unknown account '${account}'. Use list_accounts.`);
    return account;
  }
  const r = await pool.query("SELECT id FROM accounts ORDER BY id");
  if (r.rowCount === 1) return r.rows[0].id;
  throw new Error(
    r.rowCount ? "Several accounts exist: pass 'account'." : "No accounts yet. Use add_account.",
  );
}

export async function listChats(
  a: string,
  o: { query?: string; only?: "groups" | "direct" | "waiting_on_me" } & Page,
) {
  const where = ["ch.account_id=$1"];
  const args: unknown[] = [a];
  if (o.query) {
    args.push(like(o.query));
    where.push(`(ch.name ILIKE $${args.length} OR ch.jid ILIKE $${args.length})`);
  }
  if (o.only === "groups") where.push("ch.is_group");
  if (o.only === "direct") where.push("NOT ch.is_group");
  if (o.only === "waiting_on_me") where.push("NOT ch.is_group AND ch.last_from_me IS FALSE");
  args.push(o.limit, off(o));
  const r = await pool.query(
    `SELECT ch.jid, COALESCE(ch.name, ct.name, ct.notify) AS name, ch.is_group, ch.last_message_at,
            ch.last_from_me,
            (SELECT left(text, 200) FROM messages m WHERE m.account_id=ch.account_id AND m.chat_jid=ch.jid
             ORDER BY m.ts DESC LIMIT 1) AS last_text
     FROM chats ch LEFT JOIN contacts ct ON ct.account_id=ch.account_id AND ct.id=ch.jid
     WHERE ${where.join(" AND ")}
     ORDER BY ch.last_message_at DESC NULLS LAST, ch.jid
     LIMIT $${args.length - 1} OFFSET $${args.length}`,
    args,
  );
  return r.rows;
}

export async function listMessages(
  a: string,
  o: { chatJid: string; after?: string; before?: string; query?: string } & Page,
) {
  const where = ["m.account_id=$1", "m.chat_jid=$2"];
  const args: unknown[] = [a, o.chatJid];
  if (o.after) {
    args.push(o.after);
    where.push(`m.ts >= $${args.length}`);
  }
  if (o.before) {
    args.push(o.before);
    where.push(`m.ts <= $${args.length}`);
  }
  if (o.query) {
    args.push(like(o.query));
    where.push(`m.text ILIKE $${args.length}`);
  }
  args.push(o.limit, off(o));
  const r = await pool.query(
    `SELECT ${MSG_COLS} ${MSG_FROM} WHERE ${where.join(" AND ")}
     ORDER BY m.ts DESC, m.id LIMIT $${args.length - 1} OFFSET $${args.length}`,
    args,
  );
  return r.rows;
}

/** Substring search, case-insensitive. Works for languages without spaces between words. */
export async function searchMessages(
  a: string,
  o: { query: string; chatJid?: string; after?: string; before?: string } & Page,
) {
  const where = ["m.account_id=$1", "m.text ILIKE $2"];
  const args: unknown[] = [a, like(o.query)];
  if (o.chatJid) {
    args.push(o.chatJid);
    where.push(`m.chat_jid=$${args.length}`);
  }
  // Without a start date, search the last 30 days; pass `after` to look further back.
  if (o.after) {
    args.push(o.after);
    where.push(`m.ts >= $${args.length}`);
  } else {
    where.push("m.ts >= now() - interval '30 days'");
  }
  if (o.before) {
    args.push(o.before);
    where.push(`m.ts <= $${args.length}`);
  }
  args.push(o.limit, off(o));
  const r = await pool.query(
    `SELECT ${MSG_COLS} ${MSG_FROM} WHERE ${where.join(" AND ")}
     ORDER BY m.ts DESC, m.id LIMIT $${args.length - 1} OFFSET $${args.length}`,
    args,
  );
  return r.rows;
}

export async function findPeople(a: string, person: string) {
  const digits = person.replace(/\D/g, "");
  const r = await pool.query(
    `SELECT id, jid, name, notify FROM contacts
     WHERE account_id=$1 AND (name ILIKE $2 OR notify ILIKE $2 OR ($3 <> '' AND id LIKE $4))
     ORDER BY name NULLS LAST LIMIT 20`,
    [a, like(person), digits, `%${digits}%`],
  );
  return r.rows as { id: string; jid: string | null; name: string | null; notify: string | null }[];
}

export async function personMessages(
  a: string,
  o: { ids: string[]; after: string; before?: string; includeMentionsOfMe: boolean } & Page,
) {
  const me = await pool.query("SELECT phone FROM accounts WHERE id=$1", [a]);
  const myJid = me.rows[0]?.phone ? `${me.rows[0].phone}@s.whatsapp.net` : null;
  const args: unknown[] = [a, o.ids, o.after];
  const who = [
    "m.sender_jid = ANY($2)",
    "(NOT ch.is_group AND m.chat_jid = ANY($2) AND NOT m.from_me)",
  ];
  if (o.includeMentionsOfMe && myJid) {
    args.push(myJid);
    who.push(`$${args.length} = ANY(m.mentioned)`);
  }
  const where = ["m.account_id=$1", `(${who.join(" OR ")})`, "m.ts >= $3"];
  if (o.before) {
    args.push(o.before);
    where.push(`m.ts <= $${args.length}`);
  }
  args.push(o.limit, off(o));
  const r = await pool.query(
    `SELECT ${MSG_COLS} ${MSG_FROM} WHERE ${where.join(" AND ")}
     ORDER BY m.ts DESC, m.id LIMIT $${args.length - 1} OFFSET $${args.length}`,
    args,
  );
  return r.rows;
}

export async function recentActivity(
  a: string,
  o: { after: string; includeGroups: boolean; chatLimit: number; perChat: number },
) {
  const chats = await pool.query(
    `SELECT m.chat_jid, COUNT(*)::int AS message_count, MAX(m.ts) AS last_at
     FROM messages m JOIN chats ch ON ch.account_id=m.account_id AND ch.jid=m.chat_jid
     WHERE m.account_id=$1 AND m.ts >= $2 AND ($3 OR NOT ch.is_group)
     GROUP BY m.chat_jid ORDER BY MAX(m.ts) DESC LIMIT $4`,
    [a, o.after, o.includeGroups, o.chatLimit],
  );
  const out = [];
  for (const c of chats.rows) {
    const msgs = await pool.query(
      `SELECT ${MSG_COLS} ${MSG_FROM} WHERE m.account_id=$1 AND m.chat_jid=$2 AND m.ts >= $3
       ORDER BY m.ts DESC LIMIT $4`,
      [a, c.chat_jid, o.after, o.perChat],
    );
    out.push({ ...c, messages: msgs.rows });
  }
  return out;
}

export async function messageContext(
  a: string,
  o: { chatJid: string; messageId: string; before: number; after: number },
) {
  const one = `SELECT ${MSG_COLS} ${MSG_FROM} WHERE m.account_id=$1 AND m.chat_jid=$2 AND m.id=$3`;
  const target = await pool.query(one, [a, o.chatJid, o.messageId]);
  if (!target.rowCount) return null;
  const msg = target.rows[0];
  const quoted = msg.quoted_id
    ? ((await pool.query(one, [a, o.chatJid, msg.quoted_id])).rows[0] ?? null)
    : null;
  const before = await pool.query(
    `SELECT ${MSG_COLS} ${MSG_FROM} WHERE m.account_id=$1 AND m.chat_jid=$2 AND (m.ts, m.id) < ($3, $4)
     ORDER BY m.ts DESC, m.id DESC LIMIT $5`,
    [a, o.chatJid, msg.ts, o.messageId, o.before],
  );
  const after = await pool.query(
    `SELECT ${MSG_COLS} ${MSG_FROM} WHERE m.account_id=$1 AND m.chat_jid=$2 AND (m.ts, m.id) > ($3, $4)
     ORDER BY m.ts, m.id LIMIT $5`,
    [a, o.chatJid, msg.ts, o.messageId, o.after],
  );
  const reactions = await pool.query(
    "SELECT reactor_jid, emoji FROM message_reactions WHERE account_id=$1 AND chat_jid=$2 AND message_id=$3",
    [a, o.chatJid, o.messageId],
  );
  return {
    message: msg,
    quoted,
    before: before.rows.reverse(),
    after: after.rows,
    reactions: reactions.rows,
  };
}

/** The oldest stored message in a chat, used as the starting point for a history request. */
export async function oldestMessage(a: string, chatJid: string) {
  const r = await pool.query(
    `SELECT id, from_me, sender_jid, ts FROM messages
     WHERE account_id=$1 AND chat_jid=$2 ORDER BY ts ASC, id ASC LIMIT 1`,
    [a, chatJid],
  );
  if (!r.rowCount) return null;
  const m = r.rows[0];
  return {
    id: m.id as string,
    fromMe: m.from_me as boolean,
    // In groups the sender is the participant; in private chats it equals the chat.
    participant: m.sender_jid && m.sender_jid !== chatJid ? (m.sender_jid as string) : undefined,
    ts: m.ts as Date,
  };
}
