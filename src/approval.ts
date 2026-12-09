import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * Asks the human, not the assistant, to approve something. Resolves true only on an explicit "yes".
 * The assistant can call the tool, but it cannot see or answer the approval form.
 */
export type AskHuman = (message: string) => Promise<boolean>;

export class ApprovalUnavailable extends Error {}

/** Approval via MCP elicitation. Fails closed when the client cannot show a form. */
export function elicitationAsk(server: McpServer): AskHuman {
  return async (message) => {
    if (!server.server.getClientCapabilities()?.elicitation) {
      throw new ApprovalUnavailable(
        "This MCP client cannot show approval forms (MCP elicitation), so nothing was approved. " +
          "Use a client that supports it, such as Claude Code.",
      );
    }
    const r = await server.server.elicitInput({
      message,
      requestedSchema: {
        type: "object",
        properties: {
          approve: {
            type: "boolean",
            title: "Approve",
            description: "Tick to approve. Leave unticked or decline to refuse.",
          },
        },
        required: ["approve"],
      },
    });
    return r.action === "accept" && r.content?.approve === true;
  };
}
