import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool.js";
import { JITTER_MAX_MS, JITTER_MIN_MS, SendWorker, type WorkerDeps } from "../src/send/worker.js";
import * as s from "../src/store/sends.js";
import { attachIngest } from "../src/whatsapp/ingest.js";
import { hasDb, resetDb } from "./helpers/db.js";
import { FakeSocket } from "./helpers/fakeSocket.js";

const CHAT = "60111111111@s.whatsapp.net";
const OTHER = "60122222222@s.whatsapp.net";

async function queue(text = "hello", chat = CHAT, replyTo?: string) {
  const { rows } = await pool.query(
    "INSERT INTO drafts(account_id,chat_jid,text,reply_to,status,approved_at) VALUES ('a',$1,$2,$3,'queued',now()) RETURNING id",
    [chat, text, replyTo ?? null],
  );
  return rows[0].id as string;
}
const draft = async (id: string) =>
  (await pool.query("SELECT * FROM drafts WHERE id=$1", [id])).rows[0];

function setup(over: Partial<WorkerDeps> = {}) {
  const sock = new FakeSocket();
  const clock = { now: 1_000_000, paused: false, connected: true };
  const audits: { detail: Record<string, unknown>; ok: boolean }[] = [];
  const w = new SendWorker({
    socketFor: () => (clock.connected ? sock.asSocket() : undefined),
    paused: async () => clock.paused,
    now: () => clock.now,
    random: () => 0.5,
    sleep: async () => {},
    audit: async (_a, detail, ok) => void audits.push({ detail, ok }),
    ...over,
  });
  return { w, sock, clock, audits };
}

describe.skipIf(!hasDb)("send worker", () => {
  beforeAll(resetDb);
  afterAll(async () => void (await pool.end()));

  beforeEach(async () => {
    await pool.query("DELETE FROM accounts");
    await pool.query(
      `INSERT INTO accounts(id,label,policy) VALUES ('a','A','{"mode":"confirm_send"}')`,
    );
    for (const [chat, id] of [
      [CHAT, "m1"],
      [OTHER, "m2"],
    ])
      await pool.query(
        "INSERT INTO messages(account_id,chat_jid,id,from_me,ts,kind,text) VALUES ('a',$1,$2,true,now(),'text','hi')",
        [chat, id],
      );
  });

  it("sends a queued draft once, with typing first, and records the WhatsApp id", async () => {
    const t = setup();
    const id = await queue("Dinner at 8?");
    expect(await t.w.tick()).toEqual({ a: "sent" });
    expect(t.sock.sent).toEqual([
      { jid: CHAT, content: { text: "Dinner at 8?" }, opts: undefined },
    ]);
    expect(t.sock.presence[0]).toEqual({ type: "composing", jid: CHAT });
    expect(await draft(id)).toMatchObject({ status: "sent", wa_msg_id: "WA-1" });
    expect(await t.w.tick()).toEqual({});
    expect(t.sock.sent).toHaveLength(1);
  });

  it("waits a random 8-30s gap between sends", async () => {
    const t = setup();
    await queue("one");
    await queue("two");
    expect((await t.w.tick()).a).toBe("sent");
    expect((await t.w.tick()).a).toBe("waiting");
    const gap = JITTER_MIN_MS + Math.floor(0.5 * (JITTER_MAX_MS - JITTER_MIN_MS));
    t.clock.now += gap - 1;
    expect((await t.w.tick()).a).toBe("waiting");
    t.clock.now += 1;
    expect((await t.w.tick()).a).toBe("sent");
  });

  it("sends nothing while paused, and resumes after", async () => {
    const t = setup();
    await queue();
    t.clock.paused = true;
    expect((await t.w.tick()).a).toBe("paused");
    expect(t.sock.sent).toHaveLength(0);
    t.clock.paused = false;
    expect((await t.w.tick()).a).toBe("sent");
  });

  it("sends nothing when the account is not connected (e.g. restricted)", async () => {
    const t = setup();
    const id = await queue();
    t.clock.connected = false;
    expect((await t.w.tick()).a).toBe("not connected");
    expect((await draft(id)).status).toBe("queued");
  });

  it("never sends for read_only or draft_only accounts, even with a forged queued row", async () => {
    const t = setup();
    await queue();
    for (const mode of ["read_only", "draft_only"]) {
      await pool.query("UPDATE accounts SET policy=$1", [{ mode }]);
      expect((await t.w.tick()).a).toBe("policy forbids sending");
    }
    expect(t.sock.sent).toHaveLength(0);
  });

  it("stops at the hourly cap", async () => {
    const t = setup();
    await pool.query(`UPDATE accounts SET policy='{"mode":"confirm_send","maxPerHour":2}'`);
    for (const x of ["1", "2", "3"]) await queue(x);
    for (let i = 0; i < 3; i++) {
      await t.w.tick();
      t.clock.now += JITTER_MAX_MS;
    }
    expect(t.sock.sent).toHaveLength(2);
    expect((await t.w.tick()).a).toBe("hourly cap reached");
  });

  it("stops at the daily cap", async () => {
    const t = setup();
    await pool.query(`UPDATE accounts SET policy='{"mode":"confirm_send","maxPerDay":1}'`);
    await pool.query(
      "INSERT INTO drafts(account_id,chat_jid,text,status,sending_at) VALUES ('a',$1,'old','sent',now()-interval '3 hours')",
      [CHAT],
    );
    await queue();
    expect((await t.w.tick()).a).toBe("daily cap reached");
  });

  it("fails (does not send) a draft whose chat is no longer allowed", async () => {
    const t = setup();
    const id = await queue("x", "60999999999@s.whatsapp.net");
    expect((await t.w.tick()).a).toBe("failed: rules");
    expect((await draft(id)).status).toBe("failed");
    expect(t.sock.sent).toHaveLength(0);
  });

  it("refuses the same text to more than 3 chats an hour", async () => {
    const t = setup();
    for (const c of ["601", "602", "603"])
      await pool.query(
        "INSERT INTO drafts(account_id,chat_jid,text,status,sending_at) VALUES ('a',$1,'promo','sent',now())",
        [`${c}@s.whatsapp.net`],
      );
    const id = await queue("promo");
    expect((await t.w.tick()).a).toBe("failed: same text");
    expect((await draft(id)).status).toBe("failed");
  });

  it("marks a send error delivery_unknown and never retries it", async () => {
    const t = setup();
    t.sock.failSend = true;
    const id = await queue();
    expect((await t.w.tick()).a).toBe("delivery_unknown");
    t.sock.failSend = false;
    t.clock.now += JITTER_MAX_MS;
    await t.w.tick();
    expect(t.sock.sent).toHaveLength(0);
    expect((await draft(id)).status).toBe("delivery_unknown");
  });

  it("turns drafts left 'sending' by a crash into delivery_unknown on startup", async () => {
    const id = await queue();
    await pool.query("UPDATE drafts SET status='sending', sending_at=now() WHERE id=$1", [id]);
    expect(await s.recoverInterrupted()).toBe(1);
    expect((await draft(id)).status).toBe("delivery_unknown");
  });

  it("does not send a draft cancelled before it is claimed", async () => {
    const t = setup();
    const id = await queue();
    await pool.query("UPDATE drafts SET status='cancelled' WHERE id=$1", [id]);
    expect(await t.w.tick()).toEqual({});
    expect(t.sock.sent).toHaveLength(0);
  });

  it("quotes the original message when replying", async () => {
    const t = setup();
    await queue("yes", CHAT, "m1");
    await t.w.tick();
    expect(t.sock.sent[0].opts).toMatchObject({ quoted: { key: { id: "m1", fromMe: true } } });
  });

  it("records server and delivery receipts from the socket", async () => {
    const t = setup();
    const id = await queue();
    await t.w.tick();
    attachIngest("a", t.sock.asSocket());
    t.sock.emit("messages.update", [
      { key: { id: "WA-1", fromMe: true, remoteJid: CHAT }, update: { status: 3 } },
    ]);
    await new Promise((r) => setTimeout(r, 100));
    const row = await draft(id);
    expect(row.acked_at).not.toBeNull();
    expect(row.delivered_at).not.toBeNull();
  });

  it("flags a sent message with no server ack as delivery_unknown", async () => {
    const t = setup();
    const id = await queue();
    await t.w.tick();
    await pool.query("UPDATE drafts SET sent_at=now()-interval '10 minutes' WHERE id=$1", [id]);
    expect(await s.flagUnacked()).toBe(1);
    expect((await draft(id)).status).toBe("delivery_unknown");
  });

  it("audits sends with length only, never the text", async () => {
    const t = setup();
    await queue("secret words");
    await t.w.tick();
    expect(JSON.stringify(t.audits)).not.toContain("secret");
    expect(t.audits[0]).toMatchObject({ ok: true, detail: { chars: 12 } });
  });
});
