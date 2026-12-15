import { EventEmitter } from "node:events";
import type { WASocket } from "@whiskeysockets/baileys";

/**
 * A stand-in for a Baileys socket. Tests drive it by calling the emit helpers,
 * so no real WhatsApp number or network is involved.
 */
export class FakeSocket {
  private bus = new EventEmitter();
  user: { id: string } | undefined;
  /** Calls made to fetchMessageHistory, newest last. */
  historyRequests: { count: number; key: unknown; ts: unknown }[] = [];
  fetchMessageHistory = async (count: number, key: unknown, ts: unknown) => {
    this.historyRequests.push({ count, key, ts });
    return `REQ-${this.historyRequests.length}`;
  };
  /** Messages "sent" through this socket. Set failSend to make the next sends throw. */
  sent: { jid: string; content: unknown; opts: unknown }[] = [];
  presence: { type: string; jid: string }[] = [];
  failSend = false;
  sendMessage = async (jid: string, content: unknown, opts?: unknown) => {
    if (this.failSend) throw new Error("socket closed");
    this.sent.push({ jid, content, opts });
    return { key: { id: `WA-${this.sent.length}`, remoteJid: jid, fromMe: true } };
  };
  sendPresenceUpdate = async (type: string, jid: string) => void this.presence.push({ type, jid });
  ev = { on: (event: string, fn: (...a: never[]) => void) => this.bus.on(event, fn as never) };

  emitQr(qr = "FAKE-QR-DATA") {
    this.bus.emit("connection.update", { qr });
  }
  emitOpen(phone = "60123456789") {
    this.user = { id: `${phone}:7@s.whatsapp.net` };
    this.bus.emit("connection.update", { connection: "open" });
  }
  emitClose(statusCode: number, message = "closed") {
    const error = Object.assign(new Error(message), { output: { statusCode } });
    this.bus.emit("connection.update", { connection: "close", lastDisconnect: { error } });
  }
  /** Emit any Baileys event, e.g. fake.emit("messages.upsert", { messages: [...], type: "notify" }). */
  emit(event: string, payload: unknown) {
    this.bus.emit(event, payload);
  }
  emitCreds() {
    this.bus.emit("creds.update", {});
  }
  asSocket() {
    return this as unknown as WASocket;
  }
}
