import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { elicitationAsk, type AskHuman } from "../approval.js";
import { audited } from "../audit.js";
import { pool } from "../db/pool.js";
import { parsePolicy, POLICY_MODES, type Policy } from "../policy.js";

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

/** True unless the stored flag is exactly false: an unreadable flag counts as paused. */
export async function sendsPaused(): Promise<boolean> {
  const { rows } = await pool.query("SELECT value FROM app_settings WHERE key='sends_paused'");
  return rows[0]?.value !== false;
}

export async function resumeSends(ask: AskHuman): Promise<boolean> {
  if (!(await ask("Resume outgoing WhatsApp sends for ALL accounts?"))) return false;
  await pool.query(
    "INSERT INTO app_settings(key,value,updated_at) VALUES('sends_paused','false',now()) " +
      "ON CONFLICT (key) DO UPDATE SET value='false', updated_at=now()",
  );
  return true;
}

/** Changes an account's policy after the human approves the exact new policy. */
export async function setPolicy(
  account: string,
  wanted: Record<string, unknown>,
  ask: AskHuman,
): Promise<Policy | null> {
  const { rows } = await pool.query("SELECT policy FROM accounts WHERE id=$1", [account]);
  if (!rows.length) throw new Error(`Unknown account '${account}'.`);
  const before = parsePolicy(rows[0].policy);
  // Only keys actually given change; an omitted key must not reset to the default.
  const given = Object.fromEntries(Object.entries(wanted).filter(([, v]) => v !== undefined));
  const after = parsePolicy({ ...before, ...given });
  const ok = await ask(
    `Change WhatsApp account '${account}' policy?\n\nFrom: ${JSON.stringify(before)}\nTo:   ${JSON.stringify(after)}`,
  );
  if (!ok) return null;
  const stored = {
    mode: after.mode,
    allowlist: after.allowlist,
    maxPerHour: after.maxPerHour,
    maxPerDay: after.maxPerDay,
  };
  await pool.query("UPDATE accounts SET policy=$2 WHERE id=$1", [account, JSON.stringify(stored)]);
  return after;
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

  server.registerTool(
    "resume_sends",
    {
      description:
        "Ask the human to resume outgoing sends after pause_sends. Needs their approval in a form you cannot answer.",
    },
    audited("resume_sends", async () =>
      text(
        (await resumeSends(elicitationAsk(server)))
          ? "Sends resumed."
          : "Not approved. Still paused.",
      ),
    ),
  );

  server.registerTool(
    "set_policy",
    {
      description:
        "Ask the human to change an account's write policy (mode, allowlist, caps). Needs their approval in a form " +
        "you cannot answer. Caps can only be lowered below 20/hour and 50/day; groups stay off.",
      inputSchema: {
        account: z.string().min(1).max(40),
        mode: z.enum(POLICY_MODES).optional(),
        allowlist: z.array(z.string().min(3).max(100)).max(200).optional(),
        maxPerHour: z.number().int().min(0).max(20).optional(),
        maxPerDay: z.number().int().min(0).max(50).optional(),
      },
    },
    audited("set_policy", async ({ account, ...wanted }) => {
      const p = await setPolicy(account, wanted, elicitationAsk(server));
      return text(p ? `Policy updated: ${JSON.stringify(p)}` : "Not approved. Policy unchanged.");
    }),
  );
}
