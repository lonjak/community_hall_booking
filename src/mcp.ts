import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import QRCode from "qrcode";
import { z } from "zod";
import { audited } from "./audit.js";
import { pool } from "./db/pool.js";
import { parsePolicy } from "./policy.js";
import { registerAdminTools } from "./tools/admin.js";
import { registerDraftTools } from "./tools/drafts.js";
import { registerHistoryTools } from "./tools/history.js";
import { registerReadTools } from "./tools/read.js";
import { manager } from "./whatsapp/manager.js";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const json = (v: unknown) => text(JSON.stringify(v, null, 2));
const accountArg = z.string().min(1).max(40).describe("Account id, e.g. 'personal' or 'business'");

export function buildServer() {
  const server = new McpServer({ name: "wa-mcp", version: "0.1.0" });

  server.registerTool(
    "list_accounts",
    { description: "List configured WhatsApp accounts and their connection state." },
    audited("list_accounts", async () => {
      const { rows } = await pool.query(
        "SELECT id,label,kind,phone,policy FROM accounts ORDER BY id",
      );
      return json(
        rows.map((r) => ({
          ...r,
          policy: parsePolicy(r.policy),
          connection: manager.status(r.id),
        })),
      );
    }),
  );

  server.registerTool(
    "add_account",
    {
      description:
        "Register a WhatsApp account (new linked device). Starts pairing; then call pair_account to get the QR. New accounts are read-only.",
      inputSchema: {
        account: accountArg,
        label: z.string().min(1).max(80),
        kind: z.enum(["personal", "business"]).default("personal"),
      },
    },
    audited("add_account", async ({ account, label, kind }) => {
      await pool.query(
        "INSERT INTO accounts(id,label,kind) VALUES($1,$2,$3) ON CONFLICT (id) DO NOTHING",
        [account, label, kind],
      );
      await manager.start(account);
      return text(`Account '${account}' registered. Call pair_account to scan the QR.`);
    }),
  );

  server.registerTool(
    "connection_status",
    {
      description:
        "Connection state of an account: idle, connecting, awaiting_qr, open, logged_out or restricted.",
      inputSchema: { account: accountArg },
    },
    audited("connection_status", async ({ account }) => json(manager.status(account))),
  );

  server.registerTool(
    "pair_account",
    {
      description:
        "Get the current pairing QR for an account (WhatsApp > Linked devices > Link a device). QR rotates every ~20s; call again if it expires.",
      inputSchema: { account: accountArg },
    },
    audited("pair_account", async ({ account }) => {
      await manager.start(account);
      await new Promise((r) => setTimeout(r, 2500));
      const qr = manager.qr(account);
      if (!qr) return text(JSON.stringify(manager.status(account)));
      // A real image scans reliably; terminal art gets stretched by line spacing.
      const png = await QRCode.toBuffer(qr, { type: "png", margin: 4, scale: 8 });
      return {
        content: [
          {
            type: "text" as const,
            text: "Scan this QR in WhatsApp > Linked devices (expires in ~20s):",
          },
          { type: "image" as const, data: png.toString("base64"), mimeType: "image/png" },
        ],
      };
    }),
  );

  registerReadTools(server);
  registerHistoryTools(server);
  registerAdminTools(server);
  registerDraftTools(server);

  return server;
}
