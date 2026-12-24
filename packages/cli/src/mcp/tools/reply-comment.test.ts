import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeAgentControls } from "@inspa/core";
import { afterEach, describe, expect, it } from "vitest";
import { writeServerInfo } from "../../selection-api.js";
import { NOT_RUNNING, tool } from "./reply-comment.js";
import { lockedRefusal } from "./variants.js";

const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("\n");

let stub: Server | undefined;
const tmps: string[] = [];
afterEach(async () => {
  if (stub) await new Promise<void>((r) => stub!.close(() => r()));
  stub = undefined;
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmpRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-reply-"));
  tmps.push(root);
  return root;
}

interface Seen {
  method?: string;
  url?: string;
  token?: string;
  body: unknown;
}

const NOTES = [
  { id: "n1", n: 1, src: "src/App.tsx:7:5", text: "Make it louder" },
  { id: "n2", n: 2, src: "src/Header.tsx:3:1", text: "Too tight", resolved: true },
];

/** A stub Inspa server with the notes routes. `fail` makes one path answer 409. */
async function stubServer(root: string, seen: Seen[], fail?: string): Promise<void> {
  stub = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, token: req.headers["x-inspa-token"] as string | undefined, body: raw ? JSON.parse(raw) : undefined });
      res.writeHead(req.url === fail ? 409 : 200, { "content-type": "application/json" });
      if (req.url === fail) return res.end(JSON.stringify({ ok: false, error: "busy" }));
      res.end(JSON.stringify(req.method === "GET" ? { notes: NOTES } : { ok: true, notes: NOTES }));
    });
  });
  await new Promise<void>((r) => stub!.listen(0, "127.0.0.1", r));
  await writeServerInfo(root, { url: `http://127.0.0.1:${(stub.address() as AddressInfo).port}`, pid: process.pid, token: "tok" });
}

describe("MCP reply_comment (#143)", () => {
  it("is served from the protocol schema: id required, text and resolve optional", () => {
    expect(tool.name).toBe("reply_comment");
    expect(tool.inputSchema.required).toEqual(["id"]);
  });

  it("posts the reply in the comment's thread, credited to the calling agent, with the server's token", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    await stubServer(root, seen);
    const r = await tool.run({ id: "n1", text: "  Done: bumped the weight. " }, { root, client: "claude-code" });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe("Comment #1: replied. The designer sees it in Inspa.");
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["GET /api/session/notes", "POST /api/session/notes/reply"]);
    expect(seen[1]!.body).toEqual({ id: "n1", text: "Done: bumped the weight.", author: "claude" });
    expect(seen.every((s) => s.token === "tok")).toBe(true);
  });

  it("takes the number get_comments lists, with or without its #", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    await stubServer(root, seen);
    for (const id of ["#1", "1"]) expect(text(await tool.run({ id, text: "On it" }, { root }))).toMatch(/^Comment #1: replied/);
    expect(seen.filter((s) => s.method === "POST").map((s) => (s.body as { id: string }).id)).toEqual(["n1", "n1"]);
    expect((await tool.run({ id: "#9", text: "hi" }, { root })).isError).toBe(true);
  });

  it("replies and resolves in one call", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    await stubServer(root, seen);
    const r = await tool.run({ id: "n1", text: "Done", resolve: true }, { root });
    expect(text(r)).toBe("Comment #1: replied and resolved. The designer sees it in Inspa.");
    expect(seen[2]).toMatchObject({ url: "/api/session/notes/update", body: { id: "n1", resolved: true, resolvedBy: "Agent" } });
  });

  it("only resolves when there is no text, and doesn't re-resolve a resolved comment", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    await stubServer(root, seen);
    expect(text(await tool.run({ id: "n1", resolve: true }, { root }))).toBe("Comment #1: resolved. The designer sees it in Inspa.");
    expect(text(await tool.run({ id: "n2", resolve: true }, { root }))).toBe("Comment #2: was already resolved. The designer sees it in Inspa.");
    expect(seen.filter((s) => s.method === "POST").map((s) => s.url)).toEqual(["/api/session/notes/update"]);
  });

  it("guardrails: refuses a comment on a locked element before writing anything", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    await stubServer(root, seen);
    writeAgentControls(root, { lock: "src/App.tsx:7:5" });
    const r = await tool.run({ id: "n1", text: "Done", resolve: true }, { root });
    expect(r.isError).toBe(true);
    expect(text(r)).toBe(lockedRefusal("src/App.tsx:7"));
    expect(seen.filter((s) => s.method === "POST")).toEqual([]);
  });

  it("refuses an empty call, an unknown id, and reports a server refusal", async () => {
    const root = tmpRoot();
    const seen: Seen[] = [];
    await stubServer(root, seen, "/api/session/notes/reply");
    expect(text(await tool.run({ id: "n1" }, { root }))).toMatch(/^Nothing to do/);
    expect(text(await tool.run({ id: "n1", text: "  " }, { root }))).toMatch(/non-empty reply/);
    const unknown = await tool.run({ id: "nope", text: "hi" }, { root });
    expect(unknown.isError).toBe(true);
    expect(text(unknown)).toMatch(/No comment "nope"/);
    const busy = await tool.run({ id: "n1", text: "hi" }, { root });
    expect(busy.isError).toBe(true);
    expect(text(busy)).toBe("Inspa couldn't post the reply (409): busy");
  });

  it("says Inspa isn't running when there is no server.json", async () => {
    const r = await tool.run({ id: "n1", text: "hi" }, { root: tmpRoot() });
    expect(text(r)).toBe(NOT_RUNNING);
  });
});
