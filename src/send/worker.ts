import type { WASocket } from "@whiskeysockets/baileys";
import pino from "pino";
import { config } from "../config.js";
import { pool } from "../db/pool.js";
import { canSend, parsePolicy } from "../policy.js";
import { assertCanDraft } from "../store/drafts.js";
import * as s from "../store/sends.js";

const logger = pino({ level: config.logLevel });

/** Random gap between two sends from one account. */
export const JITTER_MIN_MS = 8_000;
export const JITTER_MAX_MS = 30_000;
/** How often the worker looks at the queue. Pause takes effect within one tick. */
export const TICK_MS = 5_000;

export interface WorkerDeps {
  /** The account's socket only when it is connected and healthy, else undefined. */
  socketFor: (account: string) => WASocket | undefined;
  paused: () => Promise<boolean>;
  now: () => number;
  random: () => number;
  sleep: (ms: number) => Promise<void>;
  audit: (account: string, detail: Record<string, unknown>, ok: boolean) => Promise<void>;
}

const defaultAudit: WorkerDeps["audit"] = async (account, detail, ok) =>
  void (await pool
    .query(
      "INSERT INTO audit_log(account_id,tool,args,outcome,detail) VALUES($1,'send_worker',$2,$3,$4)",
      [
        account,
        JSON.stringify(detail),
        ok ? "ok" : "error",
        ok ? null : String(detail.reason ?? ""),
      ],
    )
    .catch(() => {}));

/**
 * The only code that sends. Every tick, for each account with queued drafts: check the pause switch,
 * the account's policy and caps, the jitter gap and the spam rule, then claim one draft and send it.
 * A send that errors becomes delivery_unknown and is never retried.
 */
export class SendWorker {
  private nextAt = new Map<string, number>();
  private running = false;
  private timer?: NodeJS.Timeout;

  constructor(private readonly deps: WorkerDeps) {}

  start() {
    void s
      .recoverInterrupted()
      .then((n) => n && logger.warn({ n }, "interrupted sends marked delivery_unknown"));
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass. Returns what happened per account, for tests and logs. */
  async tick(): Promise<Record<string, string>> {
    if (this.running) return {};
    this.running = true;
    const out: Record<string, string> = {};
    try {
      await s.flagUnacked();
      for (const account of await s.accountsWithQueue()) {
        out[account] = await this.step(account).catch((e) => {
          logger.warn({ account, err: String(e) }, "send step failed");
          return `error: ${String(e)}`;
        });
      }
    } finally {
      this.running = false;
    }
    return out;
  }

  private async step(account: string): Promise<string> {
    if (await this.deps.paused()) return "paused";
    if ((this.nextAt.get(account) ?? 0) > this.deps.now()) return "waiting";
    const sock = this.deps.socketFor(account);
    if (!sock) return "not connected";

    const { rows } = await pool.query("SELECT policy FROM accounts WHERE id=$1", [account]);
    const policy = parsePolicy(rows[0]?.policy);
    if (!canSend(policy)) return "policy forbids sending";
    const counts = await s.sendCounts(account);
    if (counts.hour >= policy.maxPerHour) return "hourly cap reached";
    if (counts.day >= policy.maxPerDay) return "daily cap reached";

    const d = await s.nextQueued(account);
    if (!d) return "empty";

    // Rules may have changed since approval: re-check, and fail (not retry) if they no longer hold.
    try {
      await assertCanDraft(account, d.chat_jid);
    } catch (e) {
      await s.markFailed(d.id, String((e as Error).message));
      await this.deps.audit(account, { draft: d.id, reason: "rules changed" }, false);
      return "failed: rules";
    }
    if ((await s.sameTextChats(account, d.chat_jid, d.text)) >= s.MAX_SAME_TEXT_CHATS_PER_HOUR) {
      await s.markFailed(d.id, "same text already sent to too many chats this hour");
      await this.deps.audit(account, { draft: d.id, reason: "same text limit" }, false);
      return "failed: same text";
    }
    if (await this.deps.paused()) return "paused";
    if (!(await s.claim(d.id))) return "lost claim";

    // From here the message may reach WhatsApp. Never retry.
    this.nextAt.set(account, this.deps.now() + this.jitter());
    try {
      await sock.sendPresenceUpdate("composing", d.chat_jid).catch(() => {});
      await this.deps.sleep(Math.min(4_000, 1_000 + d.text.length * 40));
      await sock.sendPresenceUpdate("paused", d.chat_jid).catch(() => {});
      const quoted = d.reply_to ? await s.quotedKey(account, d.chat_jid, d.reply_to) : undefined;
      const sent = await sock.sendMessage(
        d.chat_jid,
        { text: d.text },
        quoted
          ? {
              quoted: {
                key: {
                  remoteJid: d.chat_jid,
                  id: quoted.id,
                  fromMe: quoted.from_me,
                  ...(quoted.sender_jid ? { participant: quoted.sender_jid } : {}),
                },
                message: { conversation: quoted.text ?? "" },
              },
            }
          : undefined,
      );
      await s.markSent(d.id, sent?.key?.id ?? undefined);
      await this.deps.audit(account, { draft: d.id, to: d.chat_jid, chars: d.text.length }, true);
      return "sent";
    } catch (e) {
      await s.markUnknown(d.id, `send error (not retried): ${String((e as Error).message)}`);
      await this.deps.audit(
        account,
        { draft: d.id, reason: "send error, delivery unknown" },
        false,
      );
      return "delivery_unknown";
    }
  }

  private jitter() {
    return JITTER_MIN_MS + Math.floor(this.deps.random() * (JITTER_MAX_MS - JITTER_MIN_MS));
  }
}

export function defaultWorkerDeps(
  socketFor: WorkerDeps["socketFor"],
  paused: WorkerDeps["paused"],
): WorkerDeps {
  return {
    socketFor,
    paused,
    now: Date.now,
    random: Math.random,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    audit: defaultAudit,
  };
}
