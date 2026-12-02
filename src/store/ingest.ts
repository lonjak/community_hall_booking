import type { Chat, Contact, WAMessage, WAMessageKey } from "@whiskeysockets/baileys";
import { isJidGroup } from "@whiskeysockets/baileys";
import type pg from "pg";
import { pool } from "../db/pool.js";
import { extract, protocolAction, toDate } from "../whatsapp/extract.js";

const SKIP_JIDS = new Set(["status@broadcast"]); // status updates are out of scope

/** Writes WhatsApp events into Postgres. All functions are idempotent and scoped by account. */
export class MessageStore {
  constructor(private readonly db: Pick<pg.Pool, "connect" | "query"> = pool) {}

  async saveMessages(accountId: string, msgs: WAMessage[]) {
    const client = await this.db.connect();
    try {
      await client.query("BEGIN");
      for (const m of msgs) await this.saveOne(client, accountId, m);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }

  private async saveOne(c: pg.PoolClient, accountId: string, m: WAMessage) {
    const chat = m.key?.remoteJid;
    const id = m.key?.id;
    if (!chat || !id || SKIP_JIDS.has(chat)) return;

    const action = protocolAction(m);
    if (action) {
      if (action.type === "revoke") {
        await c.query(
          "UPDATE messages SET deleted_at=COALESCE(deleted_at,$4) WHERE account_id=$1 AND chat_jid=$2 AND id=$3",
          [accountId, action.chatJid, action.messageId, action.at ?? new Date()],
        );
      } else {
        await c.query(
          "UPDATE messages SET text=$4, edited_at=$5 WHERE account_id=$1 AND chat_jid=$2 AND id=$3",
          [accountId, action.chatJid, action.messageId, action.newText, action.at ?? new Date()],
        );
      }
      return;
    }

    const ex = extract(m.message);
    const ts = toDate(m.messageTimestamp);
    if (!ex || !ts) return; // stubs, calls, key-distribution notices etc.

    const fromMe = !!m.key.fromMe;
    const sender = fromMe ? null : (m.key.participant ?? chat);
    await c.query(
      `INSERT INTO messages(account_id,chat_jid,id,sender_jid,from_me,ts,kind,text,quoted_id,mentioned,media)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (account_id,chat_jid,id) DO NOTHING`,
      [
        accountId,
        chat,
        id,
        sender,
        fromMe,
        ts,
        ex.kind,
        ex.text,
        ex.quotedId,
        ex.mentioned,
        ex.media ? JSON.stringify(ex.media) : null,
      ],
    );
    await c.query(
      `INSERT INTO chats(account_id,jid,is_group,last_message_at,last_from_me)
       VALUES($1,$2,$3,$4,$5)
       ON CONFLICT (account_id,jid) DO UPDATE SET
         last_from_me = CASE WHEN chats.last_message_at IS NULL OR EXCLUDED.last_message_at >= chats.last_message_at
                             THEN EXCLUDED.last_from_me ELSE chats.last_from_me END,
         last_message_at = GREATEST(chats.last_message_at, EXCLUDED.last_message_at)`,
      [accountId, chat, !!isJidGroup(chat), ts, fromMe],
    );
  }

  async saveChats(accountId: string, chats: Partial<Chat>[]) {
    for (const ch of chats) {
      if (!ch.id || SKIP_JIDS.has(ch.id)) continue;
      const name = ch.name ?? null;
      const at = toDate(ch.conversationTimestamp);
      await this.db.query(
        `INSERT INTO chats(account_id,jid,name,is_group,last_message_at)
         VALUES($1,$2,$3,$4,$5)
         ON CONFLICT (account_id,jid) DO UPDATE SET
           name = COALESCE(EXCLUDED.name, chats.name),
           last_message_at = GREATEST(chats.last_message_at, EXCLUDED.last_message_at)`,
        [accountId, ch.id, name, !!isJidGroup(ch.id), at],
      );
    }
  }

  async saveContacts(accountId: string, contacts: Partial<Contact>[]) {
    for (const ct of contacts) {
      if (!ct.id) continue;
      await this.db.query(
        `INSERT INTO contacts(account_id,id,jid,lid,name,notify)
         VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT (account_id,id) DO UPDATE SET
           jid = COALESCE(EXCLUDED.jid, contacts.jid),
           lid = COALESCE(EXCLUDED.lid, contacts.lid),
           name = COALESCE(EXCLUDED.name, contacts.name),
           notify = COALESCE(EXCLUDED.notify, contacts.notify)`,
        [accountId, ct.id, ct.jid ?? null, ct.lid ?? null, ct.name ?? null, ct.notify ?? null],
      );
    }
  }

  async saveReaction(
    accountId: string,
    key: WAMessageKey,
    reaction: { key?: WAMessageKey | null; text?: string | null; senderTimestampMs?: unknown },
  ) {
    const chat = key.remoteJid;
    const id = key.id;
    if (!chat || !id) return;
    const reactor = reaction.key?.fromMe
      ? "me"
      : (reaction.key?.participant ?? reaction.key?.remoteJid ?? chat);
    if (!reaction.text) {
      await this.db.query(
        "DELETE FROM message_reactions WHERE account_id=$1 AND chat_jid=$2 AND message_id=$3 AND reactor_jid=$4",
        [accountId, chat, id, reactor],
      );
      return;
    }
    await this.db.query(
      `INSERT INTO message_reactions(account_id,chat_jid,message_id,reactor_jid,emoji)
       VALUES($1,$2,$3,$4,$5)
       ON CONFLICT (account_id,chat_jid,message_id,reactor_jid) DO UPDATE SET emoji=EXCLUDED.emoji, ts=now()`,
      [accountId, chat, id, reactor, reaction.text],
    );
  }

  async markDeleted(accountId: string, keys: WAMessageKey[]) {
    for (const k of keys) {
      if (!k.remoteJid || !k.id) continue;
      await this.db.query(
        "UPDATE messages SET deleted_at=COALESCE(deleted_at,now()) WHERE account_id=$1 AND chat_jid=$2 AND id=$3",
        [accountId, k.remoteJid, k.id],
      );
    }
  }
}
