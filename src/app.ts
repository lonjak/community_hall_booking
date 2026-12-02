import { timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { buildServer } from "./mcp.js";

export interface AppOptions {
  /** Max requests per minute per client IP. */
  maxPerMinute?: number;
  /** Max failed (4xx) requests per minute per client IP, to slow token guessing. */
  maxFailedPerMinute?: number;
}

export function createApp(authToken: string, opts: AppOptions = {}) {
  const app = express();
  // Fly.io terminates TLS in front of the app; trust one proxy hop so limits key on the real client IP.
  app.set("trust proxy", 1);

  const windowMs = 60_000;
  const general = rateLimit({
    windowMs,
    limit: opts.maxPerMinute ?? 300,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  });
  const failures = rateLimit({
    windowMs,
    limit: opts.maxFailedPerMinute ?? 10,
    skipSuccessfulRequests: true,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  });
  app.use(express.json({ limit: "1mb" }));

  const expected = Buffer.from(authToken);
  const authorized = (header: string | undefined) => {
    const got = Buffer.from((header ?? "").replace(/^Bearer\s+/i, ""));
    return got.length === expected.length && timingSafeEqual(got, expected);
  };

  app.get("/healthz", (_req, res) => void res.json({ ok: true }));

  app.post("/mcp", general, failures, async (req, res) => {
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
