import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  type AuthenticationState,
  type WASocket,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import pino from "pino";
import { config } from "../config.js";
import { pool } from "../db/pool.js";
import { usePgAuthState } from "./authState.js";
import { attachIngest } from "./ingest.js";

export type ConnState =
  "idle" | "connecting" | "awaiting_qr" | "open" | "logged_out" | "restricted";

interface Session {
  sock?: WASocket;
  state: ConnState;
  qr?: string;
  lastConnectedAt?: Date;
  lastError?: string;
  retries: number;
  lastHistoryRequestAt?: number;
}

/** The oldest message we hold for a chat: WhatsApp sends what came before it. */
export interface HistoryAnchor {
  chatJid: string;
  id: string;
  fromMe: boolean;
  participant?: string;
  tsMs: number;
}

/** Minimum gap between history requests per account, to keep the linked device low-key. */
export const HISTORY_COOLDOWN_MS = 60_000;
export const HISTORY_MAX_COUNT = 50;

const logger = pino({ level: config.logLevel });

/** Creates a socket for an account. Injectable so tests can use a fake. */
export type SocketFactory = (accountId: string, auth: AuthenticationState) => Promise<WASocket>;

const realSocket: SocketFactory = async (accountId, auth) => {
  const { version } = await fetchLatestBaileysVersion();
  return makeWASocket({
    version,
    auth,
    logger: logger.child({ account: accountId, level: "warn" }) as never,
    printQRInTerminal: false,
    markOnlineOnConnect: false, // don't suppress phone notifications
    syncFullHistory: false,
  });
};

export interface ManagerDeps {
  makeSocket: SocketFactory;
  loadAuth: (
    accountId: string,
  ) => Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }>;
  onPhone: (accountId: string, phone: string) => Promise<void>;
  onLoggedOut: (accountId: string) => Promise<void>;
  listAccounts: () => Promise<string[]>;
  schedule: (fn: () => void, ms: number) => unknown;
  now: () => number;
  /** Called with each new socket so message events can be stored. */
  onSocket: (accountId: string, sock: WASocket) => void;
}

const log = (accountId: string, what: string) => (e: unknown) =>
  logger.warn({ account: accountId, err: String(e) }, what);

const defaultDeps: ManagerDeps = {
  makeSocket: realSocket,
  loadAuth: usePgAuthState,
  onPhone: async (id, phone) =>
    void (await pool.query("UPDATE accounts SET phone=$2 WHERE id=$1", [id, phone])),
  onLoggedOut: async (id) =>
    void (await pool.query("DELETE FROM wa_auth WHERE account_id=$1", [id])),
  listAccounts: async () =>
    (await pool.query("SELECT id FROM accounts")).rows.map((r) => r.id as string),
  schedule: setTimeout,
  now: Date.now,
  onSocket: (id, sock) => attachIngest(id, sock),
};

export class AccountManager {
  private sessions = new Map<string, Session>();
  private readonly deps: ManagerDeps;

  constructor(deps: Partial<ManagerDeps> = {}) {
    this.deps = { ...defaultDeps, ...deps };
  }

  private get(id: string): Session {
    let s = this.sessions.get(id);
    if (!s) this.sessions.set(id, (s = { state: "idle", retries: 0 }));
    return s;
  }

  async startAll() {
    for (const id of await this.deps.listAccounts()) void this.start(id);
  }

  async start(accountId: string) {
    const s = this.get(accountId);
    if (s.state === "connecting" || s.state === "open") return;
    s.state = "connecting";

    const { state, saveCreds } = await this.deps.loadAuth(accountId);
    const sock = await this.deps.makeSocket(accountId, state);
    s.sock = sock;
    this.deps.onSocket(accountId, sock);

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
        if (phone)
          void this.deps.onPhone(accountId, phone).catch(log(accountId, "phone update failed"));
      }
      if (u.connection === "close") {
        const code = (u.lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
        s.lastError = u.lastDisconnect?.error?.message;
        s.sock = undefined;
        if (code === DisconnectReason.loggedOut) {
          s.state = "logged_out";
          void this.deps.onLoggedOut(accountId).catch(log(accountId, "auth cleanup failed"));
          return;
        }
        s.state = code === 403 || code === 401 ? "restricted" : "idle";
        // exponential backoff with jitter; avoids hammering WhatsApp (ban risk)
        const delay = Math.min(60_000, 2_000 * 2 ** s.retries++) + Math.random() * 1_000;
        this.deps.schedule(() => void this.start(accountId), delay);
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

  /**
   * Ask the phone for up to `count` messages older than `anchor`. The phone answers
   * asynchronously with a history sync, which the ingest path stores like any other.
   * Returns the request id WhatsApp assigned.
   */
  async requestHistory(accountId: string, anchor: HistoryAnchor, count: number) {
    const s = this.get(accountId);
    if (s.state !== "open" || !s.sock)
      throw new Error(`Account '${accountId}' is not connected (state: ${s.state}).`);
    const now = this.deps.now();
    if (s.lastHistoryRequestAt !== undefined) {
      const wait = s.lastHistoryRequestAt + HISTORY_COOLDOWN_MS - now;
      if (wait > 0)
        throw new Error(`History was requested recently. Try again in ${Math.ceil(wait / 1000)}s.`);
    }
    const n = Math.max(1, Math.min(HISTORY_MAX_COUNT, Math.floor(count)));
    s.lastHistoryRequestAt = now;
    return s.sock.fetchMessageHistory(
      n,
      {
        remoteJid: anchor.chatJid,
        id: anchor.id,
        fromMe: anchor.fromMe,
        ...(anchor.participant ? { participant: anchor.participant } : {}),
      },
      anchor.tsMs,
    );
  }

  /** The socket, only while the account is connected. Restricted or logged-out accounts get none. */
  sendableSocket(accountId: string): WASocket | undefined {
    const s = this.sessions.get(accountId);
    return s?.state === "open" ? s.sock : undefined;
  }

  qr(accountId: string) {
    return this.get(accountId).qr;
  }
}

export const manager = new AccountManager();
