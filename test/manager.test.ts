import { DisconnectReason, initAuthCreds } from "@whiskeysockets/baileys";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountManager, HISTORY_COOLDOWN_MS, type ManagerDeps } from "../src/whatsapp/manager.js";
import { FakeSocket } from "./helpers/fakeSocket.js";

function setup() {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const saveCreds = vi.fn(async () => {});
  const onPhone = vi.fn(async () => {});
  const onLoggedOut = vi.fn(async () => {});
  const clock = { now: 1_000_000 };
  const deps: Partial<ManagerDeps> = {
    makeSocket: async () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s.asSocket();
    },
    loadAuth: async () => ({ state: { creds: initAuthCreds(), keys: {} as never }, saveCreds }),
    onPhone,
    onLoggedOut,
    listAccounts: async () => ["personal", "business"],
    schedule: (fn, ms) => void timers.push({ fn, ms }),
    now: () => clock.now,
  };
  return { m: new AccountManager(deps), sockets, timers, saveCreds, onPhone, onLoggedOut, clock };
}

describe("AccountManager", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => void (t = setup()));

  it("starts idle", () => {
    expect(t.m.status("personal").state).toBe("idle");
  });

  it("moves to awaiting_qr and exposes the QR", async () => {
    await t.m.start("personal");
    expect(t.m.status("personal").state).toBe("connecting");
    t.sockets[0].emitQr("QR-1");
    expect(t.m.status("personal")).toMatchObject({ state: "awaiting_qr", hasQr: true });
    expect(t.m.qr("personal")).toBe("QR-1");
  });

  it("opens, clears the QR and records the phone number", async () => {
    await t.m.start("personal");
    t.sockets[0].emitQr();
    t.sockets[0].emitOpen("60111222333");
    const st = t.m.status("personal");
    expect(st.state).toBe("open");
    expect(st.hasQr).toBe(false);
    expect(st.lastConnectedAt).not.toBeNull();
    expect(t.onPhone).toHaveBeenCalledWith("personal", "60111222333");
  });

  it("persists credentials when they update", async () => {
    await t.m.start("personal");
    t.sockets[0].emitCreds();
    expect(t.saveCreds).toHaveBeenCalledOnce();
  });

  it("does not start a second socket while connecting or open", async () => {
    await t.m.start("personal");
    await t.m.start("personal");
    expect(t.sockets).toHaveLength(1);
    t.sockets[0].emitOpen();
    await t.m.start("personal");
    expect(t.sockets).toHaveLength(1);
  });

  it("clears stored auth and does not reconnect when logged out", async () => {
    await t.m.start("personal");
    t.sockets[0].emitOpen();
    t.sockets[0].emitClose(DisconnectReason.loggedOut);
    expect(t.m.status("personal").state).toBe("logged_out");
    expect(t.onLoggedOut).toHaveBeenCalledWith("personal");
    expect(t.timers).toHaveLength(0);
  });

  it("marks 403 as restricted and schedules a reconnect", async () => {
    await t.m.start("personal");
    t.sockets[0].emitClose(403, "forbidden");
    expect(t.m.status("personal")).toMatchObject({ state: "restricted", lastError: "forbidden" });
    expect(t.timers).toHaveLength(1);
  });

  it("backs off exponentially with jitter, capped at 60s, and resets after a successful open", async () => {
    const delays: number[] = [];
    for (let i = 0; i < 8; i++) {
      await t.m.start("personal");
      t.sockets.at(-1)!.emitClose(DisconnectReason.connectionClosed);
      delays.push(t.timers.at(-1)!.ms);
    }
    // base delays 2s,4s,8s,16s,32s,60s,60s,60s plus up to 1s jitter
    const base = [2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000];
    delays.forEach((d, i) => {
      expect(d).toBeGreaterThanOrEqual(base[i]);
      expect(d).toBeLessThan(base[i] + 1000);
    });

    await t.m.start("personal");
    t.sockets.at(-1)!.emitOpen();
    t.sockets.at(-1)!.emitClose(DisconnectReason.connectionClosed);
    expect(t.timers.at(-1)!.ms).toBeLessThan(3000);
  });

  it("reconnect timer starts a new socket", async () => {
    await t.m.start("personal");
    t.sockets[0].emitClose(DisconnectReason.connectionClosed);
    t.timers[0].fn();
    await vi.waitFor(() => expect(t.sockets).toHaveLength(2));
  });

  it("keeps accounts independent and starts all configured accounts", async () => {
    await t.m.startAll();
    await vi.waitFor(() => expect(t.sockets).toHaveLength(2));
    t.sockets[0].emitOpen();
    expect(t.m.status("personal").state).toBe("open");
    expect(t.m.status("business").state).toBe("connecting");
  });

  describe("requestHistory", () => {
    const anchor = { chatJid: "6011@s.whatsapp.net", id: "M1", fromMe: false, tsMs: 1700000000000 };

    it("refuses when the account is not connected", async () => {
      await expect(t.m.requestHistory("personal", anchor, 10)).rejects.toThrow(/not connected/);
      await t.m.start("personal");
      await expect(t.m.requestHistory("personal", anchor, 10)).rejects.toThrow(/connecting/);
    });

    it("asks the socket for history older than the anchor", async () => {
      await t.m.start("personal");
      t.sockets[0].emitOpen();
      const id = await t.m.requestHistory(
        "personal",
        { ...anchor, participant: "6022@s.whatsapp.net" },
        20,
      );
      expect(id).toBe("REQ-1");
      expect(t.sockets[0].historyRequests[0]).toEqual({
        count: 20,
        key: {
          remoteJid: anchor.chatJid,
          id: "M1",
          fromMe: false,
          participant: "6022@s.whatsapp.net",
        },
        ts: anchor.tsMs,
      });
    });

    it("caps the count at 50", async () => {
      await t.m.start("personal");
      t.sockets[0].emitOpen();
      await t.m.requestHistory("personal", anchor, 500);
      expect(t.sockets[0].historyRequests[0].count).toBe(50);
    });

    it("enforces a cooldown per account", async () => {
      await t.m.startAll();
      await vi.waitFor(() => expect(t.sockets).toHaveLength(2));
      t.sockets.forEach((s) => s.emitOpen());
      await t.m.requestHistory("personal", anchor, 5);
      await expect(t.m.requestHistory("personal", anchor, 5)).rejects.toThrow(/Try again in 60s/);
      await t.m.requestHistory("business", anchor, 5); // other accounts are unaffected
      t.clock.now += HISTORY_COOLDOWN_MS;
      await expect(t.m.requestHistory("personal", anchor, 5)).resolves.toBe("REQ-2");
    });
  });
});
