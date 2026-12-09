import { randomUUID, timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import express from "express";
import { rateLimit } from "express-rate-limit";
import { buildServer } from "./mcp.js";

export interface AppOptions {
  /** Max requests per minute per client IP. */
  maxPerMinute?: number;
  /** Max failed (4xx) requests per minute per client IP, to slow token guessing. */
  maxFailedPerMinute?: number;
  /** Sessions idle longer than this are closed. */
  sessionIdleMs?: number;
}

/** Upper bound on open MCP sessions, so a misbehaving client cannot exhaust memory. */
export const MAX_SESSIONS = 50;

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
  // Only requests with a wrong or missing token count here: it exists to slow token guessing.
  // (Counting "unsuccessful" responses instead would also count every event stream a client closes.)
  const failures = rateLimit({
    windowMs,
    limit: opts.maxFailedPerMinute ?? 10,
    skip: (req) => authorized(req.headers.authorization),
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

  // Stateful sessions: approvals (MCP elicitation) need the server to ask the client a question in the
  // middle of a tool call and get the answer back on a later request of the same session.
  interface Live {
    transport: StreamableHTTPServerTransport;
    lastSeen: number;
  }
  const sessions = new Map<string, Live>();
  const idleMs = opts.sessionIdleMs ?? 60 * 60_000;
  const sweep = setInterval(() => {
    const cutoff = Date.now() - idleMs;
    for (const l of sessions.values()) if (l.lastSeen < cutoff) void l.transport.close();
  }, 60_000);
  sweep.unref();

  const sessionOf = (req: express.Request) => {
    const id = req.headers["mcp-session-id"];
    const live = typeof id === "string" ? sessions.get(id) : undefined;
    if (live) live.lastSeen = Date.now();
    return live;
  };

  app.post("/mcp", general, failures, async (req, res) => {
    if (!authorized(req.headers.authorization)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const live = sessionOf(req);
    if (live) {
      await live.transport.handleRequest(req, res, req.body);
      return;
    }
    if (!isInitializeRequest(req.body)) {
      // Unknown or expired session (e.g. after a deploy): 404 tells the client to start a new one.
      res
        .status(req.headers["mcp-session-id"] ? 404 : 400)
        .json({ error: "no session; initialize first" });
      return;
    }
    if (sessions.size >= MAX_SESSIONS) {
      res.status(503).json({ error: "too many sessions" });
      return;
    }
    const server = buildServer();
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => void sessions.set(id, { transport, lastSeen: Date.now() }),
    });
    transport.onclose = () => {
      if (transport.sessionId) sessions.delete(transport.sessionId);
      void server.close();
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  // GET opens the server-to-client stream; DELETE ends a session.
  const existing = async (req: express.Request, res: express.Response) => {
    if (!authorized(req.headers.authorization)) {
      res.status(401).json({ error: "unauthorized" });
      return;
    }
    const live = sessionOf(req);
    if (!live) {
      res.status(404).json({ error: "unknown session" });
      return;
    }
    await live.transport.handleRequest(req, res);
  };
  app.get("/mcp", general, failures, existing);
  app.delete("/mcp", general, failures, existing);

  app.all("/mcp", (_req, res) => void res.status(405).json({ error: "method not allowed" }));
  return app;
}
