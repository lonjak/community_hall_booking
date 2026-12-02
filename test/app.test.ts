import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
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

const rpc = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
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

  it("accepts the right token and lists the tools", async () => {
    const r = await post(`Bearer ${TOKEN}`);
    expect(r.status).toBe(200);
    const body = await r.text();
    for (const tool of ["list_accounts", "add_account", "connection_status", "pair_account"]) {
      expect(body).toContain(tool);
    }
  });

  it("rejects GET /mcp", async () => {
    expect((await fetch(`${base}/mcp`)).status).toBe(405);
  });
});
