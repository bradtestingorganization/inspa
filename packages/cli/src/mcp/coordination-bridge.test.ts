/**
 * `inspa mcp`'s bridge to the daemon's scope coordinator (#556, coordination-bridge.ts): two MCP servers built the way
 * `inspa mcp` builds them (`coordinationBridge`, no coordinator of their own), each with its own SDK client, against
 * one real daemon (`startInspaServer` with a design session) found through `.inspa/server.json`. Their leases are
 * the daemon's, beside its own runs.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FakeAgent } from "@inspa/core";
import { BRIDGED_COORDINATION_TOOLS, COMMANDS, coordinationCallCommand } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeServerInfo } from "../selection-api.js";
import { startInspaServer, type InspaServer } from "../server.js";
import { createSessionState } from "../session-state.js";
import { createMcpServer } from "./server.js";
import type { McpTool } from "./types.js";

const fakeUi = fileURLToPath(new URL("../../test/fixtures/fake-ui/", import.meta.url));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** A plain tool, to see that any other call renews the caller's leases on the daemon. */
const ping: McpTool = {
  name: "ping",
  description: "ping",
  inputSchema: { type: "object" },
  run: async () => ({ content: [{ type: "text", text: "pong" }] }),
};

let root: string;
let daemon: InspaServer;
const clients: Client[] = [];

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-bridge-"));
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src", "A.tsx"), "export function A() {\n  return <div>A</div>;\n}\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  const session = createSessionState(root, { resume: false, prReader: null });
  daemon = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:1/",
    port: 0,
    edit: { root, agent: new FakeAgent(), session },
    fileWatch: false,
  });
  await writeServerInfo(root, {
    url: daemon.url,
    pid: process.pid,
    token: daemon.token,
  });
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  await daemon.close();
  rmSync(root, { recursive: true, force: true });
});

/** An `inspa mcp` (bridged) and its client, named `name` in `initialize`; `"all"`: every tool `inspa mcp` serves. */
async function agent(name: string, at = root, tools: McpTool[] | "all" = [ping]): Promise<Client> {
  const server = createMcpServer({
    root: at,
    version: "test",
    ...(tools === "all" ? {} : { tools }),
    coordinationBridge: true,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name, version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  clients.push(client);
  return client;
}

type TextResult = {
  content: Array<{ type: string; text?: string }>;
  isError?: boolean;
};
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = (await c.callTool({ name, arguments: args })) as TextResult;
  const text = r.content[0]!.text!;
  return {
    isError: r.isError === true,
    text,
    json: (() => {
      try {
        return JSON.parse(text) as Record<string, unknown>;
      } catch {
        return undefined;
      }
    })(),
  };
};

describe("inspa mcp's coordination bridge", () => {
  it("lists the five bridged tools and keeps the runs desk's ask_designer", async () => {
    const { tools } = await (await agent("cursor", root, "all")).listTools();
    const names = tools.map((t) => t.name);
    for (const name of BRIDGED_COORDINATION_TOOLS) expect(names.filter((n) => n === name)).toHaveLength(1);
    // The runs desk's ask_designer (text / quickAnswers, the run card), not the coordinator's (question / options).
    const ask = tools.filter((t) => t.name === "ask_designer");
    expect(ask).toHaveLength(1);
    expect(Object.keys((ask[0]!.inputSchema as { properties: object }).properties)).toContain("quickAnswers");
    expect(COMMANDS.map((c) => c.path)).toEqual(expect.arrayContaining(["/api/coordination/call", "/api/coordination/touch"]));
  });

  it("A granted, B queued naming A, A releases, B granted; list_runs shows both, on the daemon's scheduler", async () => {
    const a = await agent("cursor");
    const b = await agent("claude-code");
    const first = await call(a, "claim_scope", { files: ["src/A.tsx"] });
    expect(first.json).toMatchObject({ status: "granted" });
    const second = await call(b, "claim_scope", { files: ["src/A.tsx"] });
    expect(second.json).toMatchObject({ status: "queued", holder: "cursor" });

    // The leases are the daemon's: its scheduler holds A's, and its run records name the clients.
    const { scheduler } = daemon.runs!;
    expect(scheduler.heldLeases().map((l) => l.holder)).toEqual([first.json!.leaseId]);
    const listed = await call(b, "list_runs");
    expect(listed.json!.runs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          runId: first.json!.leaseId,
          agent: "cursor",
          scope: { files: ["src/A.tsx"], elements: [] },
          state: "running",
          external: true,
        }),
        expect.objectContaining({
          runId: second.json!.leaseId,
          agent: "claude-code",
          state: "queued",
          external: true,
        }),
      ]),
    );

    // Only its own client may give a lease back.
    expect(await call(b, "release_scope", { leaseId: first.json!.leaseId })).toMatchObject({ isError: true });
    expect((await call(a, "release_scope", { leaseId: first.json!.leaseId })).json).toMatchObject({ released: first.json!.leaseId });
    await expect.poll(() => scheduler.get(String(second.json!.leaseId))?.state).toBe("running");
    expect((await call(b, "claim_scope", { files: ["src/A.tsx"] })).json).toEqual({ status: "granted", leaseId: second.json!.leaseId });
    await expect.poll(() => scheduler.get(String(first.json!.leaseId))?.state).toMatch(/landed|failed|stopped/);

    expect(
      (
        await call(b, "report_progress", {
          runId: second.json!.leaseId,
          status: "working",
          step: "Tightening the header",
        })
      ).json,
    ).toEqual({ ok: true });
    expect((await call(b, "list_runs")).json!.runs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          runId: second.json!.leaseId,
          progress: { status: "working", step: "Tightening the header" },
        }),
      ]),
    );
  });

  it("post_comment reaches the daemon's event socket as one comment.created", async () => {
    const seen: string[] = [];
    daemon.events.subscribe((f) => seen.push(f.event.type));
    const a = await agent("cursor");
    const posted = await call(a, "post_comment", {
      elementId: "src/A.tsx:2:10",
      body: "This wraps at 320px.",
    });
    expect(posted.json).toMatchObject({ elementId: "src/A.tsx:2:10" });
    expect(seen.filter((t) => t === "comment.created")).toHaveLength(1);
  });

  it("any other tool call renews the caller's leases on the daemon", async () => {
    const a = await agent("cursor");
    const { leaseId } = (await call(a, "claim_scope", { files: ["src/A.tsx"] })).json as { leaseId: string };
    const { scheduler } = daemon.runs!;
    const before = scheduler.heldLeases().find((l) => l.holder === leaseId)!.expiresAt;
    await new Promise((r) => setTimeout(r, 30));
    expect((await call(a, "ping")).text).toBe("pong");
    await expect.poll(() => scheduler.heldLeases().find((l) => l.holder === leaseId)!.expiresAt).toBeGreaterThan(before);
  });

  it("bad arguments are refused without asking the daemon; the daemon refuses a bad call body", async () => {
    const a = await agent("cursor");
    expect(await call(a, "claim_scope", { files: [] })).toMatchObject({
      isError: true,
    });
    const res = await fetch(new URL(coordinationCallCommand.path, daemon.url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-inspa-token": daemon.token,
      },
      body: JSON.stringify({ tool: "ask_designer", args: { question: "?" } }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ reason: "invalid-request" });
  });

  it("with no Inspa running, says so and holds nothing", async () => {
    const elsewhere = mkdtempSync(path.join(tmpdir(), "inspa-mcp-bridge-none-"));
    try {
      const a = await agent("cursor", elsewhere);
      const r = await call(a, "claim_scope", { files: ["src/A.tsx"] });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/isn't running/);
      expect(daemon.runs!.scheduler.list()).toHaveLength(0);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
