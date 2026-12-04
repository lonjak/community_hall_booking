import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { audited } from "../audit.js";
import * as q from "../store/queries.js";
import { HISTORY_COOLDOWN_MS, HISTORY_MAX_COUNT, manager } from "../whatsapp/manager.js";

type Manager = Pick<typeof manager, "requestHistory">;

export function registerHistoryTools(server: McpServer, m: Manager = manager) {
  server.registerTool(
    "request_history_sync",
    {
      description:
        `Ask the phone for older messages in one chat, before the oldest one stored. ` +
        `The phone must be online; messages arrive within a minute or so and are stored automatically, ` +
        `then read them with list_messages. Up to ${HISTORY_MAX_COUNT} per request, ` +
        `one request per account every ${HISTORY_COOLDOWN_MS / 1000}s.`,
      inputSchema: {
        account: z
          .string()
          .min(1)
          .max(40)
          .optional()
          .describe("Account id. Optional when only one account exists."),
        chat_jid: z.string().min(3).max(100).describe("Chat JID from list_chats."),
        count: z.number().int().min(1).max(HISTORY_MAX_COUNT).default(HISTORY_MAX_COUNT),
      },
    },
    audited("request_history_sync", async (a) => {
      const acc = await q.resolveAccount(a.account);
      const oldest = await q.oldestMessage(acc, a.chat_jid);
      if (!oldest)
        throw new Error(
          "No stored messages in this chat to start from. WhatsApp needs one; wait for a message or the initial sync.",
        );
      const requestId = await m.requestHistory(
        acc,
        {
          chatJid: a.chat_jid,
          id: oldest.id,
          fromMe: oldest.fromMe,
          participant: oldest.participant,
          tsMs: oldest.ts.getTime(),
        },
        a.count,
      );
      const result = {
        account: acc,
        chat_jid: a.chat_jid,
        request_id: requestId,
        requested: a.count,
        older_than: oldest.ts.toISOString(),
        next: "Call list_messages for this chat in a minute to read what arrived.",
      };
      return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
    }),
  );
}
