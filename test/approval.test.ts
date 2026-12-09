import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { pool } from "../src/db/pool.js";
import * as d from "../src/store/drafts.js";
import { resumeSends, sendsPaused, setPolicy } from "../src/tools/admin.js";
import { hasDb, resetDb } from "./helpers/db.js";

const CHAT = "60111111111@s.whatsapp.net";
const TOKEN = "test-token-0123456789";
const notPaused = async () => false;
const status = async (id: string) =>
  (await pool.query("SELECT status FROM drafts WHERE id=$1", [id])).rows[0].status;
const policyOf = async () =>
  (await pool.query("SELECT policy FROM accounts WHERE id='a'")).rows[0].policy;

describe.skipIf(!hasDb)("human approval", () => {
  beforeAll(resetDb);
  afterAll(async () => void (await pool.end()));

  beforeEach(async () => {
    await pool.query("DELETE FROM accounts");
    await pool.query("UPDATE app_settings SET value='false' WHERE key='sends_paused'");
    await pool.query(
      `INSERT INTO accounts(id,label,policy) VALUES ('a','A','{"mode":"confirm_send"}')`,
    );
    await pool.query(
      "INSERT INTO messages(account_id,chat_jid,id,from_me,ts,kind,text) VALUES ('a',$1,'m1',true,now(),'text','hi')",
      [CHAT],
    );
  });

  describe("approveDraft", () => {
    it("queues only on an explicit yes, showing the exact text", async () => {
      const { id } = await d.createDraft("a", CHAT, "Dinner at 8?");
      const ask = vi.fn(async () => true);
      expect(await d.approveDraft("a", id, ask, notPaused)).toBe("queued");
      expect(ask.mock.calls[0][0]).toContain("Dinner at 8?");
      expect(await status(id)).toBe("queued");
    });

    it("leaves the draft alone when the human declines", async () => {
      const { id } = await d.createDraft("a", CHAT, "x");
      expect(await d.approveDraft("a", id, async () => false, notPaused)).toBe("declined");
      expect(await status(id)).toBe("draft");
    });

    it("refuses without asking when the account cannot send or sends are paused", async () => {
      const { id } = await d.createDraft("a", CHAT, "x");
      const ask = vi.fn(async () => true);
      await expect(d.approveDraft("a", id, ask, async () => true)).rejects.toThrow(/paused/);
      await pool.query(`UPDATE accounts SET policy='{"mode":"draft_only"}'`);
      await expect(d.approveDraft("a", id, ask, notPaused)).rejects.toThrow(/confirm_send/);
      expect(ask).not.toHaveBeenCalled();
      expect(await status(id)).toBe("draft");
    });

    it("does not queue a draft whose text changed while the human was looking", async () => {
      const { id } = await d.createDraft("a", CHAT, "original");
      const sneaky = async () => {
        await d.editDraft("a", id, "swapped");
        return true;
      };
      await expect(d.approveDraft("a", id, sneaky, notPaused)).rejects.toThrow(/changed/);
      expect(await status(id)).toBe("draft");
    });

    it("cannot approve twice", async () => {
      const { id } = await d.createDraft("a", CHAT, "x");
      await d.approveDraft("a", id, async () => true, notPaused);
      await expect(d.approveDraft("a", id, async () => true, notPaused)).rejects.toThrow(/queued/);
    });
  });

  describe("admin approvals", () => {
    it("set_policy changes only given fields, clamps caps, and needs a yes", async () => {
      expect(await setPolicy("a", { maxPerHour: 5 }, async () => false)).toBeNull();
      expect(await policyOf()).toEqual({ mode: "confirm_send" });
      const p = await setPolicy("a", { maxPerHour: 5, mode: undefined }, async () => true);
      expect(p).toMatchObject({ mode: "confirm_send", maxPerHour: 5, maxPerDay: 50 });
    });

    it("resume_sends needs a yes", async () => {
      await pool.query("UPDATE app_settings SET value='true' WHERE key='sends_paused'");
      expect(await resumeSends(async () => false)).toBe(false);
      expect(await sendsPaused()).toBe(true);
      expect(await resumeSends(async () => true)).toBe(true);
      expect(await sendsPaused()).toBe(false);
    });
  });

  describe("end to end over HTTP", () => {
    let server: Server;
    let url: string;
    beforeAll(async () => {
      server = createApp(TOKEN).listen(0);
      await new Promise((r) => server.once("listening", r));
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    });
    afterAll(() => void server.close());

    const connect = async (answer?: boolean) => {
      const client = new Client(
        { name: "t", version: "1" },
        { capabilities: answer === undefined ? {} : { elicitation: {} } },
      );
      if (answer !== undefined) {
        client.setRequestHandler(ElicitRequestSchema, async () => ({
          action: "accept",
          content: { approve: answer },
        }));
      }
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
        }),
      );
      return client;
    };
    const send = (c: Client, id: string) =>
      c.callTool({ name: "send_draft", arguments: { account: "a", id } }) as Promise<{
        isError?: boolean;
        content: { text: string }[];
      }>;

    it("fails closed when the client cannot show an approval form", async () => {
      const { id } = await d.createDraft("a", CHAT, "x");
      const c = await connect();
      const r = await send(c, id);
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/cannot show approval forms/);
      expect(await status(id)).toBe("draft");
      await c.close();
    });

    it("queues when the human approves in the form, and not when they refuse", async () => {
      const yes = await d.createDraft("a", CHAT, "yes please");
      const no = await d.createDraft("a", CHAT, "no thanks");
      const approve = await connect(true);
      const refuse = await connect(false);
      expect((await send(approve, yes.id)).content[0].text).toContain('"queued"');
      expect((await send(refuse, no.id)).content[0].text).toContain('"declined"');
      expect([await status(yes.id), await status(no.id)]).toEqual(["queued", "draft"]);
      await approve.close();
      await refuse.close();
    });
  });
});
