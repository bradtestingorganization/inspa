import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeServerInfo } from "../../selection-api.js";
import { MAX_DIFF_LINES, NO_SESSION, NOT_RUNNING, tool } from "./session.js";

const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("\n");

let stub: Server | undefined;
const tmps: string[] = [];
const requested: string[] = [];
afterEach(async () => {
  if (stub) await new Promise<void>((r) => stub!.close(() => r()));
  stub = undefined;
  requested.length = 0;
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A stub Inspa server answering GET /api/session and /api/session/diff?step=N. */
async function stubServer(session: unknown, diffs: Record<number, unknown[]> = {}): Promise<string> {
  stub = createServer((req, res) => {
    requested.push(req.url ?? "");
    const url = new URL(req.url ?? "/", "http://x");
    res.setHeader("content-type", "application/json");
    if (url.pathname === "/api/session") return res.end(JSON.stringify({ session }));
    if (url.pathname === "/api/session/diff") {
      const n = Number(url.searchParams.get("step"));
      return res.end(JSON.stringify({ diffs: diffs[n] ?? [] }));
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => stub!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
}

function tmpRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-session-"));
  tmps.push(root);
  return root;
}

const SESSION = {
  id: "s1",
  name: "Pricing polish",
  cur: 2,
  steps: [
    { n: 0, kind: "manual", at: "2026-01-01T00:00:00.000Z" },
    { n: 1, kind: "prompt", prompt: "make the hero\n bigger", src: "src/Hero.tsx:4:5", route: "/", files: ["src/Hero.tsx"], at: "" },
    { n: 2, kind: "inspector", summary: "padding 24px", src: "src/Card.tsx:6:7", route: "/pricing", files: ["src/Card.css"], at: "" },
    { n: 3, kind: "variant", summary: "Picked option B", files: ["src/Button.tsx", "src/Button.css"], at: "" },
  ],
};

describe("MCP get_session (#989)", () => {
  it("has an object schema with an optional diff arg and says when to call it", () => {
    expect(tool.name).toBe("get_session");
    expect(tool.inputSchema.type).toBe("object");
    expect(tool.description).toMatch(/before changing UI the designer has been editing in Inspa/);
  });

  it("without .inspa/server.json answers the hint as text, not an error", async () => {
    const r = await tool.run({}, { root: tmpRoot() });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe(NOT_RUNNING);
  });

  it("with a stale server.json (nothing listening) answers the hint", async () => {
    const root = tmpRoot();
    await writeServerInfo(root, { url: "http://127.0.0.1:1", pid: process.pid });
    const r = await tool.run({}, { root });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe(NOT_RUNNING);
  });

  it("says there's no session yet when the server has none", async () => {
    const root = tmpRoot();
    await writeServerInfo(root, { url: await stubServer(null), pid: process.pid });
    const r = await tool.run({}, { root });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe(NO_SESSION);
  });

  it("lists 3 steps with the one after cur marked undone", async () => {
    const root = tmpRoot();
    await writeServerInfo(root, { url: await stubServer(SESSION), pid: process.pid });
    const r = await tool.run({}, { root });
    expect(r.isError).toBeFalsy();
    const out = text(r);
    expect(out).toContain('Inspa session "Pricing polish"');
    expect(out).toMatch(/Current step: 2 of 3 \(steps 3-3 are undone/);
    expect(out).toContain("1. prompt: make the hero bigger (src/Hero.tsx:4:5, /) - src/Hero.tsx\n");
    expect(out).toContain("2. inspector: padding 24px (src/Card.tsx:6:7, /pricing) - src/Card.css\n");
    expect(out).toContain("3. variant: Picked option B - src/Button.tsx, src/Button.css [undone]");
    expect(out).not.toMatch(/^0\./m);
    expect(out).not.toMatch(/^[12]\..*\[undone\]/m);
    expect(requested).toEqual(["/api/session"]);
  });

  it("with diff: n also returns that step's diff", async () => {
    const root = tmpRoot();
    const url = await stubServer(SESSION, {
      2: [{ file: "src/Card.css", status: "modified", diff: "@@ -1,3 +1,3 @@\n .card {\n-  padding: 16px;\n+  padding: 24px;\n", added: 1, removed: 1 }],
    });
    await writeServerInfo(root, { url, pid: process.pid });
    const r = await tool.run({ diff: 2 }, { root });
    expect(r.isError).toBeFalsy();
    const out = text(r);
    expect(out).toContain("Step 2 diff:\n--- src/Card.css (modified, +1 -1)\n@@ -1,3 +1,3 @@");
    expect(out).toContain("+  padding: 24px;");
    expect(out).not.toMatch(/truncated/);
    expect(requested).toContain("/api/session/diff?step=2");
  });

  it("caps a long diff at ~400 lines with a truncated note", async () => {
    const root = tmpRoot();
    const body = Array.from({ length: 1000 }, (_, i) => `+line ${i}`).join("\n");
    const url = await stubServer(SESSION, { 1: [{ file: "src/Hero.tsx", status: "modified", diff: `@@ -0,0 +1,1000 @@\n${body}\n`, added: 1000, removed: 0 }] });
    await writeServerInfo(root, { url, pid: process.pid });
    const out = text(await tool.run({ diff: 1 }, { root }));
    const diffPart = out.slice(out.indexOf("Step 1 diff:"));
    const lines = diffPart.split("\n");
    expect(lines.length).toBeLessThanOrEqual(MAX_DIFF_LINES + 2);
    expect(out).toContain("+line 0");
    expect(out).not.toContain("+line 999");
    expect(lines[lines.length - 1]).toMatch(/truncated: \d+ more line\(s\) not shown/);
  });

  it("explains a step number past the end and rejects a bad diff arg", async () => {
    const root = tmpRoot();
    await writeServerInfo(root, { url: await stubServer(SESSION), pid: process.pid });
    expect(text(await tool.run({ diff: 9 }, { root }))).toMatch(/No step 9: this session has 3 step\(s\)/);
    const bad = await tool.run({ diff: "x" }, { root });
    expect(bad.isError).toBe(true);
  });
});
