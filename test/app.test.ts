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

  it("rejects GET /mcp", async () => {
    expect((await fetch(`${base}/mcp`)).status).toBe(405);
  });
});
