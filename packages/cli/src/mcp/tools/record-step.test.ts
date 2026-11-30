import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { checkpoint, createSession, writeAgentControls } from "@inspa/core";
import { lockedRefusal } from "../locks.js";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeServerInfo } from "../../selection-api.js";
import { agentOfClient, NOT_RUNNING, tool } from "./record-step.js";

const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("\n");

let stub: Server | undefined;
const tmps: string[] = [];
afterEach(async () => {
  if (stub) await new Promise<void>((r) => stub!.close(() => r()));
  stub = undefined;
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmpRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-record-"));
  tmps.push(root);
  return root;
}

interface Seen {
  method?: string;
  url?: string;
  headers: IncomingMessage["headers"];
  body: unknown;
}

/** A stub Inspa server answering POST /api/session/checkpoint with `status` + `answer`. */
async function stubServer(status: number, answer: unknown, seen: Seen[]): Promise<string> {
  stub = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : undefined });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((r) => stub!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
}

describe("MCP record_step (#990)", () => {
  it("has an object schema with a required summary", () => {
    expect(tool.name).toBe("record_step");
    expect(tool.inputSchema.type).toBe("object");
    expect(tool.inputSchema.required).toEqual(["summary"]);
  });

  it("POSTs the step with the server's token and reports the step number", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    const url = await stubServer(200, { ok: true, files: ["src/Table.tsx"], session: { id: "s1", name: "Design session", cur: 3, steps: [] } }, seen);
    await writeServerInfo(root, { url, pid: process.pid, token: "secret-token" });
    const r = await tool.run({ summary: "  Denser invoice table rows ", prompt: "denser rows", src: "src/Table.tsx:42" }, { root });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toMatch(/Recorded as step 3 of "Design session": Denser invoice table rows \(1 file: src\/Table\.tsx\)/);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("POST");
    expect(seen[0]!.url).toBe("/api/session/checkpoint");
    expect(seen[0]!.headers["x-inspa-token"]).toBe("secret-token");
    expect(seen[0]!.headers["content-type"]).toBe("application/json");
    expect(seen[0]!.body).toEqual({ summary: "Denser invoice table rows", prompt: "denser rows", src: "src/Table.tsx:42" });
  });

  it("without .inspa/server.json answers the not-running hint as text", async () => {
    const r = await tool.run({ summary: "Something" }, { root: tmpRoot() });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe(NOT_RUNNING);
    expect(text(r)).toMatch(/still on disk/);
  });

  it("with a stale server.json (nothing listening) answers the hint", async () => {
    const root = tmpRoot();
    await writeServerInfo(root, { url: "http://127.0.0.1:1", pid: process.pid, token: "x" });
    const r = await tool.run({ summary: "Something" }, { root });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe(NOT_RUNNING);
  });

  it("passes no-changes through as text and busy as an error", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    let url = await stubServer(409, { ok: false, reason: "no-changes", error: "Nothing to record: same as the current step." }, seen);
    await writeServerInfo(root, { url, pid: process.pid });
    let r = await tool.run({ summary: "Again" }, { root });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toMatch(/Nothing to record/);
    await new Promise<void>((done) => stub!.close(() => done()));
    url = await stubServer(409, { ok: false, reason: "busy", error: "An edit is still running." }, seen);
    await writeServerInfo(root, { url, pid: process.pid });
    r = await tool.run({ summary: "Again" }, { root });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/running an edit/);
  });

  it("rejects a missing or multi-line summary and a bad src without calling the server", async () => {
    const root = tmpRoot();
    expect((await tool.run({}, { root })).isError).toBe(true);
    expect((await tool.run({ summary: "a\nb" }, { root })).isError).toBe(true);
    expect((await tool.run({ summary: "ok", src: "App.tsx" }, { root })).isError).toBe(true);
  });

  it("guardrails: refuses to record edits that change a locked element; the designer's own steps don't count (#143)", async () => {
    const root = tmpRoot();
    const sh = (...a: string[]) => execFileSync("git", a, { cwd: root, stdio: "ignore" });
    sh("init", "-q", "-b", "main");
    sh("config", "user.email", "test@example.com");
    sh("config", "user.name", "Test");
    sh("config", "commit.gpgsign", "false");
    writeFileSync(path.join(root, "App.tsx"), "export const App = () => <h1>Hi</h1>;\n");
    writeFileSync(path.join(root, "Note.tsx"), "export const Note = () => <p>x</p>;\n");
    sh("add", ".");
    sh("commit", "-q", "-m", "init");
    const seen: Seen[] = [];
    const url = await stubServer(200, { ok: true, files: ["Note.tsx"], session: { id: "s1", name: "Design session", cur: 2, steps: [] } }, seen);
    await writeServerInfo(root, { url, pid: process.pid });
    writeAgentControls(root, { lock: "App.tsx:1" });

    writeFileSync(path.join(root, "App.tsx"), "export const App = () => <h1>Hello</h1>;\n");
    const r = await tool.run({ summary: "Say hello" }, { root });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe(
      `Your edits change a locked element (App.tsx:1). ${lockedRefusal("App.tsx:1")} Nothing was recorded: put it back as it was, then call record_step.`,
    );
    expect(seen).toEqual([]);

    // The designer changes the locked element in Inspa (a step), then the agent edits something else: that records.
    const session = await createSession(root, { name: "Design session" });
    await checkpoint(session, { kind: "manual", summary: "Designer's edit" });
    writeFileSync(path.join(root, "Note.tsx"), "export const Note = () => <p>y</p>;\n");
    const ok = await tool.run({ summary: "Note copy" }, { root });
    expect(ok.isError, text(ok)).toBeFalsy();
    expect(seen).toHaveLength(1);
  });

  it("guardrails: a project in a folder of its repository is checked too (#143)", async () => {
    const repo = tmpRoot();
    const root = path.join(repo, "apps", "web");
    mkdirSync(root, { recursive: true });
    const sh = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "ignore" });
    sh("init", "-q", "-b", "main");
    sh("config", "user.email", "test@example.com");
    sh("config", "user.name", "Test");
    sh("config", "commit.gpgsign", "false");
    writeFileSync(path.join(root, "App.tsx"), "export const App = () => <h1>Hi</h1>;\n");
    sh("add", ".");
    sh("commit", "-q", "-m", "init");
    writeAgentControls(root, { lock: "App.tsx:1" });
    writeFileSync(path.join(root, "App.tsx"), "export const App = () => <h1>Hello</h1>;\n");
    const r = await tool.run({ summary: "Say hello" }, { root });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/^Your edits change a locked element \(App\.tsx:1\)/);
  });
});

describe("MCP record_step credit (#141)", () => {
  it("names the agent from the MCP client that called, and the model it passes", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    const url = await stubServer(200, { ok: true, files: [], session: { id: "s1", name: "S", cur: 1, steps: [] } }, seen);
    await writeServerInfo(root, { url, pid: process.pid });
    await tool.run({ summary: "Denser rows", model: " claude-sonnet-4-5 " }, { root, client: "claude-code" });
    expect(seen[0]!.body).toEqual({ summary: "Denser rows", agent: "claude", model: "claude-sonnet-4-5" });
    await tool.run({ summary: "No client" }, { root });
    expect(seen[1]!.body).toEqual({ summary: "No client" });
    expect((await tool.run({ summary: "ok", model: 3 }, { root })).isError).toBe(true);
    expect(seen).toHaveLength(2);
  });

  it("maps known clients to Inspa's adapter names and keeps another client's own name", () => {
    expect(agentOfClient("claude-code")).toBe("claude");
    expect(agentOfClient("codex-mcp-client")).toBe("openai");
    expect(agentOfClient("cursor-vscode")).toBe("cursor");
    expect(agentOfClient("my-agent")).toBe("my-agent");
    expect(agentOfClient("  ")).toBeUndefined();
    expect(agentOfClient(undefined)).toBeUndefined();
  });
});
