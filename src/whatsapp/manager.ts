import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  type WASocket,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import pino from "pino";
import { config } from "../config.js";
import { pool } from "../db/pool.js";
import { usePgAuthState } from "./authState.js";

export type ConnState = "idle" | "connecting" | "awaiting_qr" | "open" | "logged_out" | "restricted";

interface Session {
  sock?: WASocket;
  state: ConnState;
  qr?: string;
  lastConnectedAt?: Date;
  lastError?: string;
  retries: number;
}

const logger = pino({ level: config.logLevel });

class AccountManager {
  private sessions = new Map<string, Session>();

  private get(id: string): Session {
    let s = this.sessions.get(id);
    if (!s) this.sessions.set(id, (s = { state: "idle", retries: 0 }));
    return s;
  }

  async startAll() {
    const { rows } = await pool.query("SELECT id FROM accounts");
    for (const r of rows) void this.start(r.id);
  }

  async start(accountId: string) {
    const s = this.get(accountId);
    if (s.state === "connecting" || s.state === "open") return;
    s.state = "connecting";

    const { state, saveCreds } = await usePgAuthState(accountId);
    const { version } = await fetchLatestBaileysVersion();
    const sock = makeWASocket({
      version,
      auth: state,
      logger: logger.child({ account: accountId, level: "warn" }) as any,
      printQRInTerminal: false,
      markOnlineOnConnect: false, // don't suppress phone notifications
      syncFullHistory: false,
    });
    s.sock = sock;

    sock.ev.on("creds.update", saveCreds);
    sock.ev.on("connection.update", (u) => {
      if (u.qr) {
        s.qr = u.qr;
        s.state = "awaiting_qr";
      }
      if (u.connection === "open") {
        s.state = "open";
        s.qr = undefined;
        s.retries = 0;
        s.lastError = undefined;
        s.lastConnectedAt = new Date();
        const phone = sock.user?.id?.split(":")[0]?.split("@")[0];
        if (phone) void pool.query("UPDATE accounts SET phone=$2 WHERE id=$1", [accountId, phone]);
      }
      if (u.connection === "close") {
        const code = (u.lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
        s.lastError = u.lastDisconnect?.error?.message;
        s.sock = undefined;
        if (code === DisconnectReason.loggedOut) {
          s.state = "logged_out";
          void pool.query("DELETE FROM wa_auth WHERE account_id=$1", [accountId]);
          return;
        }
        s.state = code === 403 || code === 401 ? "restricted" : "idle";
        // exponential backoff with jitter; avoids hammering WhatsApp (ban risk)
        const delay = Math.min(60_000, 2_000 * 2 ** s.retries++) + Math.random() * 1_000;
        setTimeout(() => void this.start(accountId), delay);
      }
    });
  }

  status(accountId: string) {
    const s = this.get(accountId);
    return {
      account: accountId,
      state: s.state,
      hasQr: !!s.qr,
      lastConnectedAt: s.lastConnectedAt?.toISOString() ?? null,
      lastError: s.lastError ?? null,
    };
  }

  qr(accountId: string) {
    return this.get(accountId).qr;
  }
}

export const manager = new AccountManager();
