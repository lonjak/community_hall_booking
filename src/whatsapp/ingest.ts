import type { WASocket } from "@whiskeysockets/baileys";
import pino from "pino";
import { config } from "../config.js";
import { MessageStore } from "../store/ingest.js";
import { recordReceipts } from "../store/sends.js";

const logger = pino({ level: config.logLevel });

/** Subscribe to a socket's events and persist them. Errors are logged, never thrown into Baileys. */
export function attachIngest(accountId: string, sock: WASocket, store = new MessageStore()) {
  const guard =
    <A extends unknown[]>(what: string, fn: (...a: A) => Promise<void>) =>
    (...a: A) =>
      void fn(...a).catch((e) =>
        logger.warn({ account: accountId, err: String(e) }, `ingest ${what} failed`),
      );

  sock.ev.on(
    "messaging-history.set",
    guard("history", async ({ chats, contacts, messages }) => {
      await store.saveContacts(accountId, contacts ?? []);
      await store.saveChats(accountId, chats ?? []);
      await store.saveMessages(accountId, messages ?? []);
    }),
  );
  sock.ev.on(
    "messages.upsert",
    guard("messages", async ({ messages }) => store.saveMessages(accountId, messages)),
  );
  sock.ev.on(
    "messages.update",
    guard("message update", async (updates) => {
      // A message revoked for everyone arrives with its content removed.
      const revoked = updates.filter((u) => u.update?.message === null).map((u) => u.key);
      await store.markDeleted(accountId, revoked);
      await recordReceipts(accountId, updates);
    }),
  );
  sock.ev.on(
    "messages.delete",
    guard("message delete", async (d) => {
      if ("keys" in d) await store.markDeleted(accountId, d.keys);
    }),
  );
  sock.ev.on(
    "messages.reaction",
    guard("reaction", async (rs) => {
      for (const r of rs) await store.saveReaction(accountId, r.key, r.reaction);
    }),
  );
  sock.ev.on(
    "chats.upsert",
    guard("chats", async (c) => store.saveChats(accountId, c)),
  );
  sock.ev.on(
    "chats.update",
    guard("chat update", async (c) => store.saveChats(accountId, c)),
  );
  sock.ev.on(
    "contacts.upsert",
    guard("contacts", async (c) => store.saveContacts(accountId, c)),
  );
  sock.ev.on(
    "contacts.update",
    guard("contact update", async (c) => store.saveContacts(accountId, c)),
  );
}
