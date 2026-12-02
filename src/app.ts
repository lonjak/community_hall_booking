import { timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import { buildServer } from "./mcp.js";

export function createApp(authToken: string) {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  const expected = Buffer.from(authToken);
  const authorized = (header: string | undefined) => {
    const got = Buffer.from((header ?? "").replace(/^Bearer\s+/i, ""));
    return got.length === expected.length && timingSafeEqual(got, expected);
  };

  app.get("/healthz", (_req, res) => void res.json({ ok: true }));

  app.post("/mcp", async (req, res) => {
    if (!authorized(req.headers.authorization)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    // Stateless: a fresh server + transport per request.
    const server = buildServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  app.all("/mcp", (_req, res) => void res.status(405).json({ error: "method not allowed" }));
  return app;
}
