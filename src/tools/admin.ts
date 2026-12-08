import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { audited } from "../audit.js";
import { pool } from "../db/pool.js";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

/** True unless the stored flag is exactly false: an unreadable flag counts as paused. */
export async function sendsPaused(): Promise<boolean> {
  const { rows } = await pool.query("SELECT value FROM app_settings WHERE key='sends_paused'");
  return rows[0]?.value !== false;
}

export function registerAdminTools(server: McpServer) {
  server.registerTool(
    "pause_sends",
    {
      description:
        "Kill switch: immediately stop all outgoing WhatsApp sends for every account. Safe to call any time. " +
        "Resuming needs human approval and is not available to the assistant.",
    },
    audited("pause_sends", async () => {
      await pool.query(
        "INSERT INTO app_settings(key,value,updated_at) VALUES('sends_paused','true',now()) " +
          "ON CONFLICT (key) DO UPDATE SET value='true', updated_at=now()",
      );
      return text("All sends paused.");
    }),
  );

  server.registerTool(
    "send_status",
    { description: "Whether outgoing sends are currently paused." },
    audited("send_status", async () => text(JSON.stringify({ paused: await sendsPaused() }))),
  );
}
