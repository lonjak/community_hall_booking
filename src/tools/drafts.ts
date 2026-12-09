import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { elicitationAsk } from "../approval.js";
import { audited } from "../audit.js";
import * as d from "../store/drafts.js";
import { resolveAccount } from "../store/queries.js";
import { sendsPaused } from "./admin.js";

const json = (v: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }],
});
const account = z
  .string()
  .min(1)
  .max(40)
  .optional()
  .describe("Account id. Optional when only one account exists.");
const id = z.string().regex(/^\d+$/).describe("Draft id from create_draft or list_drafts.");
const text = z.string().min(1).max(d.MAX_DRAFT_CHARS).describe("The message text.");
// Draft text is the user's own outgoing words: logged by length only.
const REDACT = ["text"];

export function registerDraftTools(server: McpServer) {
  server.registerTool(
    "create_draft",
    {
      description:
        "Propose a WhatsApp message. It is NOT sent: a human must approve it later. Only for accounts in draft_only or " +
        "confirm_send mode, and only to chats the owner has written in before (or allowlisted). No groups.",
      inputSchema: {
        account,
        chat_jid: z.string().min(3).max(100).describe("Recipient chat JID from list_chats."),
        text,
        reply_to: z
          .string()
          .max(100)
          .optional()
          .describe("Message id to quote, from list_messages."),
      },
    },
    audited(
      "create_draft",
      async (a) =>
        json(await d.createDraft(await resolveAccount(a.account), a.chat_jid, a.text, a.reply_to)),
      REDACT,
    ),
  );

  server.registerTool(
    "list_drafts",
    {
      description: "List drafts, newest first, optionally by status.",
      inputSchema: {
        account,
        status: z
          .enum(["draft", "approved", "queued", "sent", "failed", "delivery_unknown", "cancelled"])
          .optional(),
        limit: z.number().int().min(1).max(100).default(30),
      },
    },
    audited("list_drafts", async (a) =>
      json(await d.listDrafts(await resolveAccount(a.account), a.status, a.limit)),
    ),
  );

  server.registerTool(
    "edit_draft",
    {
      description: "Replace the text of a draft that has not been approved yet.",
      inputSchema: { account, id, text },
    },
    audited(
      "edit_draft",
      async (a) => json(await d.editDraft(await resolveAccount(a.account), a.id, a.text)),
      REDACT,
    ),
  );

  server.registerTool(
    "cancel_draft",
    {
      description: "Cancel a draft so it can never be sent.",
      inputSchema: { account, id },
    },
    audited("cancel_draft", async (a) =>
      json(await d.cancelDraft(await resolveAccount(a.account), a.id)),
    ),
  );

  server.registerTool(
    "send_draft",
    {
      description:
        "Ask the human to approve a draft. They see the exact text and recipient in an approval form that you cannot " +
        "answer. If they approve, the draft is queued for the paced sender; otherwise nothing happens. " +
        "Needs an account in confirm_send mode.",
      inputSchema: { account, id },
    },
    audited("send_draft", async (a) => {
      const acc = await resolveAccount(a.account);
      const result = await d.approveDraft(acc, a.id, elicitationAsk(server), sendsPaused);
      return json({
        id: a.id,
        result,
        note:
          result === "queued"
            ? "Approved and queued. Not sent yet."
            : "Not approved. Nothing queued.",
      });
    }),
  );
}
