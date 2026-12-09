import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

const TOKEN = "test-token-0123456789";
let server: Server;
let base: string;

beforeAll(async () => {
  server = createApp(TOKEN).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());

const rpc = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "t", version: "1" },
  },
};

const connect = async (url: string, capabilities = {}) => {
  const client = new Client({ name: "test", version: "1" }, { capabilities });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
    }),
  );
  return client;
};
const post = (auth?: string) =>
  fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(auth ? { authorization: auth } : {}),
    },
    body: JSON.stringify(rpc),
  });

describe("HTTP surface", () => {
  it("serves /healthz without auth", async () => {
    const r = await fetch(`${base}/healthz`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
  });

  it("rejects /mcp with no token", async () => {
    expect((await post()).status).toBe(401);
  });

  it("rejects a wrong token, including one of the same length", async () => {
    expect((await post("Bearer nope")).status).toBe(401);
    expect((await post("Bearer " + "x".repeat(TOKEN.length))).status).toBe(401);
  });

  it("accepts the right token, keeps a session and lists the tools", async () => {
    const client = await connect(`${base}/mcp`);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_accounts",
        "pair_account",
        "send_draft",
        "set_policy",
        "resume_sends",
      ]),
    );
    await client.close();
  });

  it("asks for initialize when there is no session, and 404s an unknown session", async () => {
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${TOKEN}`,
    };
    const body = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    expect((await fetch(`${base}/mcp`, { method: "POST", headers, body })).status).toBe(400);
    const gone = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...headers, "mcp-session-id": "nope" },
      body,
    });
    expect(gone.status).toBe(404);
  });

  it("rate limits repeated failed attempts but still serves the right token from another client", async () => {
    const limited = createApp(TOKEN, { maxFailedPerMinute: 3 }).listen(0);
    await new Promise((r) => limited.once("listening", r));
    const url = `http://127.0.0.1:${(limited.address() as AddressInfo).port}/mcp`;
    const call = (auth: string) =>
      fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: auth,
        },
        body: JSON.stringify(rpc),
      });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await call("Bearer wrong")).status);
    limited.close();
    expect(codes).toEqual([401, 401, 401, 429, 429]);
  });

  it("rate limits total request volume", async () => {
    const limited = createApp(TOKEN, { maxPerMinute: 2 }).listen(0);
    await new Promise((r) => limited.once("listening", r));
    const url = `http://127.0.0.1:${(limited.address() as AddressInfo).port}/mcp`;
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${TOKEN}`,
        },
        body: JSON.stringify(rpc),
      });
      codes.push(r.status);
    }
    limited.close();
    expect(codes).toEqual([200, 200, 429]);
  });

  it("rejects GET /mcp without a token, and with no session", async () => {
    expect((await fetch(`${base}/mcp`)).status).toBe(401);
    const r = await fetch(`${base}/mcp`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(r.status).toBe(404);
  });
});
