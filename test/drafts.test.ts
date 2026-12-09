import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "../src/db/pool.js";
import * as d from "../src/store/drafts.js";
import { hasDb, resetDb } from "./helpers/db.js";

const KNOWN = "60111111111@s.whatsapp.net";
const STRANGER = "60122222222@s.whatsapp.net";
const LISTED = "60133333333@s.whatsapp.net";
const GROUP = "120363000000000001@g.us";

const setMode = (mode: string, extra: Record<string, unknown> = {}) =>
  pool.query("UPDATE accounts SET policy=$1 WHERE id='a'", [JSON.stringify({ mode, ...extra })]);

describe.skipIf(!hasDb)("drafts", () => {
  beforeAll(resetDb);
  afterAll(async () => void (await pool.end()));

  beforeEach(async () => {
    await pool.query("DELETE FROM accounts");
    await pool.query("INSERT INTO accounts(id,label) VALUES ('a','A')");
    await pool.query(
      "INSERT INTO messages(account_id,chat_jid,id,from_me,ts,kind,text) VALUES " +
        "('a',$1,'m1',true,now(),'text','hello'),('a',$2,'m2',false,now(),'text','hi from a stranger')",
      [KNOWN, STRANGER],
    );
  });

  it("refuses to draft for a read_only account (the default)", async () => {
    await expect(d.createDraft("a", KNOWN, "hi")).rejects.toThrow(/read_only/);
  });

  it("drafts to a chat the owner has written in, without sending anything", async () => {
    await setMode("draft_only");
    const draft = await d.createDraft("a", KNOWN, "See you at 8");
    expect(draft).toMatchObject({ status: "draft", chat_jid: KNOWN, text: "See you at 8" });
  });

  it("blocks groups, strangers and empty or oversized text", async () => {
    await setMode("confirm_send");
    await expect(d.createDraft("a", GROUP, "hi")).rejects.toThrow(/Group/);
    await expect(d.createDraft("a", STRANGER, "hi")).rejects.toThrow(/written in before/);
    await expect(d.createDraft("a", KNOWN, "   ")).rejects.toThrow(/empty/);
    await expect(d.createDraft("a", KNOWN, "x".repeat(d.MAX_DRAFT_CHARS + 1))).rejects.toThrow(
      /over/,
    );
  });

  it("allows an allowlisted chat even with no history", async () => {
    await setMode("draft_only", { allowlist: [LISTED] });
    expect((await d.createDraft("a", LISTED, "hi")).status).toBe("draft");
  });

  it("edits and cancels drafts, then refuses to edit a cancelled one", async () => {
    await setMode("draft_only");
    const { id } = await d.createDraft("a", KNOWN, "v1");
    expect((await d.editDraft("a", id, "v2")).text).toBe("v2");
    expect((await d.cancelDraft("a", id)).status).toBe("cancelled");
    await expect(d.editDraft("a", id, "v3")).rejects.toThrow(/no longer editable/);
    await expect(d.cancelDraft("a", id)).rejects.toThrow(/no longer be cancelled/);
    expect((await d.listDrafts("a", "cancelled")).map((x) => x.id)).toEqual([id]);
  });

  it("keeps accounts apart", async () => {
    await setMode("draft_only");
    await pool.query("INSERT INTO accounts(id,label) VALUES ('b','B')");
    const { id } = await d.createDraft("a", KNOWN, "mine");
    await expect(d.cancelDraft("b", id)).rejects.toThrow(/not found/);
    expect(await d.listDrafts("b")).toEqual([]);
  });
});
