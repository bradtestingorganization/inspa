/**
 * MCP-1 (#1194): the server speaks MCP 2026-07-28 statelessly (server/discover, identity in each request's `_meta`)
 * and still serves 2025-11-25 clients through `initialize`. Both clients are fakes; no real agent is called. The
 * Claude Code frames are recorded from Claude Code 2.1.345 (`claude mcp list` against `inspa mcp`), in fixtures/.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { writeServerInfo } from "../selection-api.js";
import {
  clientFromMeta,
  createMcpServer,
  META_CLIENT_INFO,
  META_PROTOCOL_VERSION,
  runMcpServer,
  STATELESS_PROTOCOL_VERSION,
  TOOLS_LIST_CACHE_SCOPE,
  TOOLS_LIST_TTL_MS,
} from "./server.js";
import { ALL_TOOLS } from "./tools/index.js";
import { tool as recordStep } from "./tools/record-step.js";
import type { McpTool } from "./types.js";

const fixture = (name: string): JSONRPCMessage[] =>
  readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as JSONRPCMessage);

const tmps: string[] = [];
let stub: HttpServer | undefined;
afterEach(async () => {
  if (stub) await new Promise<void>((r) => stub!.close(() => r()));
  stub = undefined;
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tmpRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-stateless-"));
  tmps.push(root);
  mkdirSync(path.join(root, ".inspa"), { recursive: true });
  return root;
}

const who: McpTool = {
  name: "who",
  description: "echoes the client",
  inputSchema: { type: "object" },
  run: async (_args, ctx) => ({ content: [{ type: "text", text: ctx.client ?? "(none)" }] }),
};
const zed: McpTool = { ...who, name: "zed" };
const alpha: McpTool = { ...who, name: "alpha" };

/** Stateless 2026-07-28 metadata, as Claude Code sends it. */
const meta = (name: string) => ({
  [META_PROTOCOL_VERSION]: STATELESS_PROTOCOL_VERSION,
  [META_CLIENT_INFO]: { name, version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
});

/** A fake 2026-07-28 client: raw JSON-RPC frames, never `initialize`. */
async function rawClient(server: ReturnType<typeof createMcpServer>) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const waiting = new Map<string | number, (m: Record<string, unknown>) => void>();
  b.onmessage = (m) => {
    const id = (m as { id?: string | number }).id;
    if (id !== undefined) waiting.get(id)?.(m as Record<string, unknown>);
  };
  await server.connect(a);
  await b.start();
  let next = 1;
  const send = (m: JSONRPCMessage) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = (m as { id?: string | number }).id;
      if (id === undefined) return void b.send(m).then(() => resolve({}));
      waiting.set(id, resolve);
      void b.send(m);
    });
  const request = (method: string, params: Record<string, unknown>) =>
    send({ jsonrpc: "2.0", id: next++, method, params } as JSONRPCMessage);
  return { send, request, close: () => b.close() };
}

async function sdkClient(server: ReturnType<typeof createMcpServer>, name: string) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name, version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

type Res = { result?: Record<string, unknown>; error?: { code: number; message: string } };
const textOf = (r: Res) => ((r.result as { content: Array<{ text: string }> }).content[0]!.text);

describe("a 2026-07-28 client (stateless)", () => {
  it("server/discover answers versions, capabilities and identity", async () => {
    const seen: string[] = [];
    const server = createMcpServer({ root: tmpRoot(), version: "9.9.9", tools: [who], onClient: (c) => seen.push(c) });
    const c = await rawClient(server);
    const r = (await c.request("server/discover", { _meta: meta("fake-2026") })) as Res;
    expect(r.error).toBeUndefined();
    expect(r.result).toMatchObject({
      supportedVersions: expect.arrayContaining(["2026-07-28", "2025-11-25"]),
      capabilities: { tools: {} },
      serverInfo: { name: "inspa", version: "9.9.9" },
    });
    expect((r.result!.supportedVersions as string[])[0]).toBe("2026-07-28");
    expect(seen).toEqual(["fake-2026"]);
    // Any other unknown method is still "Method not found".
    expect(((await c.request("nope/nothing", {})) as Res).error?.code).toBe(-32601);
    await c.close();
  });

  it("tools/list and tools/call without initialize; identity read per request", async () => {
    const server = createMcpServer({ root: tmpRoot(), tools: [zed, who, alpha] });
    const c = await rawClient(server);
    const list = (await c.request("tools/list", { _meta: meta("fake-2026") })) as Res;
    expect((list.result!.tools as Array<{ name: string }>).map((t) => t.name)).toEqual(["alpha", "who", "zed"]);
    expect(list.result).toMatchObject({ ttlMs: TOOLS_LIST_TTL_MS, cacheScope: "public" });
    expect(TOOLS_LIST_CACHE_SCOPE).toBe("public");
    // Two clients over one connection: each request names its own.
    expect(textOf((await c.request("tools/call", { name: "who", arguments: {}, _meta: meta("agent-a") })) as Res)).toBe("agent-a");
    expect(textOf((await c.request("tools/call", { name: "who", arguments: {}, _meta: meta("agent-b") })) as Res)).toBe("agent-b");
    expect(textOf((await c.request("tools/call", { name: "who", arguments: {} })) as Res)).toBe("(none)");
    await c.close();
  });

  it("reads a bare _meta.clientInfo too", () => {
    expect(clientFromMeta({ clientInfo: { name: " cursor " } })).toBe("cursor");
    expect(clientFromMeta({ [META_CLIENT_INFO]: { name: "claude-code" } })).toBe("claude-code");
    expect(clientFromMeta({ [META_CLIENT_INFO]: { name: "" } })).toBeUndefined();
    expect(clientFromMeta(undefined)).toBeUndefined();
    expect(clientFromMeta({ clientInfo: "x" })).toBeUndefined();
  });
});

describe("a 2025-11-25 client (initialize)", () => {
  it("lists in the same deterministic order, with ttlMs and cacheScope, and is credited from initialize", async () => {
    const seen: string[] = [];
    const server = createMcpServer({ root: tmpRoot(), tools: [zed, who, alpha], onClient: (c) => seen.push(c) });
    const client = await sdkClient(server, "fake-2025");
    const r = await client.listTools();
    expect(r.tools.map((t) => t.name)).toEqual(["alpha", "who", "zed"]);
    expect(r).toMatchObject({ ttlMs: TOOLS_LIST_TTL_MS, cacheScope: "public" });
    const call = (await client.callTool({ name: "who", arguments: {} })) as { content: Array<{ text: string }> };
    expect(call.content[0]!.text).toBe("fake-2025");
    expect(seen).toEqual(["fake-2025"]);
    await client.close();
  });
});

describe("tools/list order (#1194)", () => {
  it("is the same twice and across restarts, for both protocol versions", async () => {
    const names = async (server: ReturnType<typeof createMcpServer>) => {
      const client = await sdkClient(server, "x");
      const n = (await client.listTools()).tools.map((t) => t.name);
      await client.close();
      return n;
    };
    const root = tmpRoot();
    const first = await names(createMcpServer({ root }));
    const second = await names(createMcpServer({ root }));
    expect(first).toEqual(second);
    expect(first).toEqual(ALL_TOOLS.map((t) => t.name).sort());
    // Restart with the registry in another order: same list.
    expect(await names(createMcpServer({ root, tools: [...ALL_TOOLS].reverse() }))).toEqual(first);
    const c = await rawClient(createMcpServer({ root }));
    const raw = (await c.request("tools/list", { _meta: meta("y") })) as Res;
    expect((raw.result!.tools as Array<{ name: string }>).map((t) => t.name)).toEqual(first);
    await c.close();
  });
});

describe("record_step credit in both protocol versions", () => {
  it("credits the client that called", async () => {
    const root = tmpRoot();
    const bodies: unknown[] = [];
    stub = createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => (raw += d));
      req.on("end", () => {
        bodies.push(JSON.parse(raw));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, files: [], session: { id: "s", name: "S", cur: bodies.length, steps: [] } }));
      });
    });
    await new Promise<void>((r) => stub!.listen(0, "127.0.0.1", r));
    await writeServerInfo(root, { url: `http://127.0.0.1:${(stub.address() as AddressInfo).port}`, pid: process.pid });

    const stateless = await rawClient(createMcpServer({ root, tools: [recordStep] }));
    const r1 = (await stateless.request("tools/call", { name: "record_step", arguments: { summary: "One" }, _meta: meta("claude-code") })) as Res;
    expect(textOf(r1)).toMatch(/^Recorded as step 1/);
    await stateless.close();

    const legacy = await sdkClient(createMcpServer({ root, tools: [recordStep] }), "codex-mcp-client");
    await legacy.callTool({ name: "record_step", arguments: { summary: "Two" } });
    await legacy.close();

    expect(bodies).toEqual([
      { summary: "One", agent: "claude" },
      { summary: "Two", agent: "openai" },
    ]);
  });
});

describe("presence names the client (#314) in both protocol versions", () => {
  async function serve(root: string, pid: number) {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const { PassThrough } = await import("node:stream");
    const stdin = new PassThrough();
    const done = runMcpServer({ root, transport: a, stdin, log: () => undefined, pid });
    return { b, stop: async () => (stdin.end(), stdin.emit("end"), await done) };
  }

  it("a 2026-07-28 client: from its first request's _meta", async () => {
    const root = tmpRoot();
    const pid = 990001;
    const { b, stop } = await serve(root, pid);
    await b.start();
    const answered = new Promise<void>((r) => (b.onmessage = () => r()));
    await b.send({ jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: meta("stateless-agent") } } as JSONRPCMessage);
    await answered;
    const rec = JSON.parse(readFileSync(path.join(root, ".inspa", "mcp", `${pid}.json`), "utf8"));
    expect(rec).toMatchObject({ pid, client: "stateless-agent" });
    await stop();
  });

  it("a 2025-11-25 client: from initialize", async () => {
    const root = tmpRoot();
    const pid = 990002;
    const { b, stop } = await serve(root, pid);
    const client = new Client({ name: "legacy-agent", version: "0" });
    await client.connect(b);
    await client.listTools();
    const rec = JSON.parse(readFileSync(path.join(root, ".inspa", "mcp", `${pid}.json`), "utf8"));
    expect(rec).toMatchObject({ pid, client: "legacy-agent" });
    await client.close();
    await stop();
  });
});

describe("Claude Code's recorded handshake (2.1.345)", () => {
  async function replay(frames: JSONRPCMessage[]) {
    const seen: string[] = [];
    const server = createMcpServer({ root: tmpRoot(), version: "test", onClient: (c) => seen.push(c) });
    const c = await rawClient(server);
    const answers: Res[] = [];
    for (const f of frames) answers.push((await c.send(f)) as Res);
    await c.close();
    return { answers: answers.filter((a) => "result" in a || "error" in a), seen };
  }

  it("stateless: discover, then tools/list with _meta", async () => {
    const frames = fixture("claude-code-2.1.345-stateless.jsonl");
    expect(frames.map((f) => (f as { method: string }).method)).toEqual(["server/discover", "tools/list"]);
    const { answers, seen } = await replay(frames);
    expect(answers.every((a) => !a.error)).toBe(true);
    expect(answers[0]!.result).toMatchObject({ supportedVersions: expect.arrayContaining(["2026-07-28"]) });
    expect(answers[1]!.result).toMatchObject({ ttlMs: TOOLS_LIST_TTL_MS, cacheScope: "public" });
    expect((answers[1]!.result!.tools as unknown[]).length).toBe(ALL_TOOLS.length);
    expect(seen).toEqual(["claude-code"]);
  });

  it("older path: initialize, initialized, tools/list", async () => {
    const frames = fixture("claude-code-2.1.345-initialize.jsonl").filter((f) => (f as { method: string }).method !== "server/discover");
    const { answers, seen } = await replay(frames);
    expect(answers.every((a) => !a.error)).toBe(true);
    expect(answers[0]!.result).toMatchObject({ protocolVersion: "2025-11-25", serverInfo: { name: "inspa" } });
    expect((answers[1]!.result!.tools as unknown[]).length).toBe(ALL_TOOLS.length);
    expect(seen).toEqual(["claude-code"]);
  });
});
