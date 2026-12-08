import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audited } from "../src/audit.js";
import { migrate } from "../src/db/migrate.js";
import { pool } from "../src/db/pool.js";
import { usePgAuthState } from "../src/whatsapp/authState.js";
import { hasDb, resetDb } from "./helpers/db.js";

describe.skipIf(!hasDb)("database", () => {
  beforeAll(async () => {
    await resetDb();
    await pool.query("INSERT INTO accounts(id,label) VALUES ('a','A'),('b','B')");
  });
  afterAll(async () => void (await pool.end()));

  describe("migrations", () => {
    it("create the expected tables and are idempotent", async () => {
      await migrate();
      const { rows } = await pool.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema='public'",
      );
      const names = rows.map((r) => r.table_name);
      expect(names).toEqual(
        expect.arrayContaining([
          "accounts",
          "wa_auth",
          "audit_log",
          "schema_migrations",
          "drafts",
          "app_settings",
        ]),
      );
    });

    it("default new accounts to read_only", async () => {
      const { rows } = await pool.query("SELECT policy, kind FROM accounts WHERE id='a'");
      expect(rows[0]).toMatchObject({ policy: { mode: "read_only" }, kind: "personal" });
    });
  });

  describe("write-path foundations", () => {
    it("start with sends not paused, and pause_sends' flag is read back", async () => {
      const { sendsPaused } = await import("../src/tools/admin.js");
      expect(await sendsPaused()).toBe(false);
      await pool.query("UPDATE app_settings SET value='true' WHERE key='sends_paused'");
      expect(await sendsPaused()).toBe(true);
      await pool.query("DELETE FROM app_settings WHERE key='sends_paused'");
      expect(await sendsPaused()).toBe(true); // missing flag fails closed
    });

    it("give drafts a 'draft' status and a unique idempotency key", async () => {
      const { rows } = await pool.query(
        "INSERT INTO drafts(account_id,chat_jid,text) VALUES ('a','x@s.whatsapp.net','hi'),('a','x@s.whatsapp.net','hi') RETURNING status, idempotency_key",
      );
      expect(rows.map((r) => r.status)).toEqual(["draft", "draft"]);
      expect(rows[0].idempotency_key).not.toBe(rows[1].idempotency_key);
    });
  });

  describe("auth state", () => {
    it("creates fresh creds, then reloads the same ones after saveCreds", async () => {
      const first = await usePgAuthState("a");
      await first.saveCreds();
      const second = await usePgAuthState("a");
      expect(second.state.creds.registrationId).toBe(first.state.creds.registrationId);
    });

    it("stores, reads and deletes signal keys, preserving Buffers", async () => {
      const { state } = await usePgAuthState("a");
      const buf = Buffer.from([1, 2, 3]);
      await state.keys.set({ "pre-key": { "7": { private: buf, public: buf } } });
      const got = await state.keys.get("pre-key", ["7", "8"]);
      expect(Buffer.from(got["7"].private)).toEqual(buf);
      expect(got["8"]).toBeUndefined();
      await state.keys.set({ "pre-key": { "7": null } });
      expect((await state.keys.get("pre-key", ["7"]))["7"]).toBeUndefined();
    });

    it("isolates accounts from each other", async () => {
      const a = await usePgAuthState("a");
      const b = await usePgAuthState("b");
      await a.state.keys.set({ session: { x: { v: 1 } as never } });
      expect((await b.state.keys.get("session", ["x"]))["x"]).toBeUndefined();
    });

    it("removes an account's auth rows when the account is deleted", async () => {
      await pool.query("INSERT INTO accounts(id,label) VALUES ('tmp','T')");
      const t = await usePgAuthState("tmp");
      await t.saveCreds();
      await pool.query("DELETE FROM accounts WHERE id='tmp'");
      const { rowCount } = await pool.query("SELECT 1 FROM wa_auth WHERE account_id='tmp'");
      expect(rowCount).toBe(0);
    });
  });

  describe("audit log", () => {
    it("records successful calls with the account and args", async () => {
      const tool = audited("demo", async (_a: { account: string }) => "ok");
      expect(await tool({ account: "a" })).toBe("ok");
      const { rows } = await pool.query(
        "SELECT account_id, tool, outcome, args FROM audit_log WHERE tool='demo'",
      );
      expect(rows[0]).toMatchObject({ account_id: "a", outcome: "ok", args: { account: "a" } });
    });

    it("records failures and rethrows", async () => {
      const tool = audited("boom", async (_a: Record<string, unknown>) => {
        throw new Error("nope");
      });
      await expect(tool({})).rejects.toThrow("nope");
      const { rows } = await pool.query("SELECT outcome, detail FROM audit_log WHERE tool='boom'");
      expect(rows[0].outcome).toBe("error");
      expect(rows[0].detail).toContain("nope");
    });
  });
});
