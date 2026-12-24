import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addNote, createSession, updateNote } from "@inspa/core";
import { writeServerInfo } from "../../selection-api.js";
import { MAX_NOTE_CHARS, MAX_NOTES, NO_NOTES, NOT_RUNNING, openComments, tool } from "./notes.js";

const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("\n");

let stub: Server | undefined;
const tmps: string[] = [];
const requests: string[] = [];
afterEach(async () => {
  if (stub) await new Promise<void>((r) => stub!.close(() => r()));
  stub = undefined;
  requests.length = 0;
  for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A stub Inspa server answering GET /api/session/notes; records every request's method and path. */
async function stubServer(notes: unknown[]): Promise<string> {
  stub = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    if (req.method === "GET" && req.url === "/api/session/notes") return res.end(JSON.stringify({ notes }));
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => stub!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(stub.address() as AddressInfo).port}`;
}

function tmpRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "inspa-mcp-notes-"));
  tmps.push(root);
  return root;
}

async function running(notes: unknown[]): Promise<string> {
  const root = tmpRoot();
  await writeServerInfo(root, { url: await stubServer(notes), pid: process.pid });
  return root;
}

const NOTES = [
  { id: "a", n: 1, src: "src/Hero.tsx:4:5", component: "Hero", route: "/", text: "keep the\n headline on one line", at: "" },
  { id: "b", n: 2, src: "src/Card.tsx:6:7", route: "/pricing", text: "use the brand blue here", at: "" },
  { id: "c", n: 3, src: "src/Hero.tsx:4:5", text: "bigger CTA", detached: true, at: "" },
];

describe("MCP get_comments (#1077, was get_notes)", () => {
  it("has an object schema with an optional src arg", () => {
    expect(tool.name).toBe("get_comments");
    expect(tool.inputSchema.type).toBe("object");
    expect((tool.inputSchema as { required?: unknown }).required).toBeUndefined();
    expect(tool.description).toMatch(/designer/);
  });

  it("lists notes newest first, one line each, with src, component and route", async () => {
    const r = await tool.run({}, { root: await running(NOTES) });
    expect(r.isError).toBeFalsy();
    const lines = text(r).split("\n");
    expect(lines[0]).toBe("Designer notes (3), newest first:");
    expect(lines[1]).toBe("#3 bigger CTA (src/Hero.tsx:4:5) [element no longer on the page]");
    expect(lines[2]).toBe("#2 use the brand blue here (src/Card.tsx:6:7, route /pricing)");
    expect(lines[3]).toBe("#1 keep the headline on one line (Hero at src/Hero.tsx:4:5, route /)");
    expect(lines).toHaveLength(4);
  });

  it("is read-only: only GETs /api/session/notes", async () => {
    await tool.run({}, { root: await running(NOTES) });
    expect(requests).toEqual(["GET /api/session/notes"]);
  });

  it("filters to notes pinned to one src", async () => {
    const root = await running(NOTES);
    const r = await tool.run({ src: "src/Hero.tsx:4:5" }, { root });
    const out = text(r);
    expect(out.split("\n")[0]).toBe("Designer notes pinned to src/Hero.tsx:4:5 (2), newest first:");
    expect(out).toContain("bigger CTA");
    expect(out).toContain("keep the headline");
    expect(out).not.toContain("brand blue");

    const none = await tool.run({ src: "src/Nope.tsx:1:1" }, { root });
    expect(none.isError).toBeFalsy();
    expect(text(none)).toBe("No designer notes pinned to src/Nope.tsx:1:1 (3 note(s) elsewhere).");
  });

  it("rejects a non-string src", async () => {
    const r = await tool.run({ src: 42 }, { root: tmpRoot() });
    expect(r.isError).toBe(true);
  });

  it("with no notes answers a plain hint", async () => {
    const r = await tool.run({}, { root: await running([]) });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe(NO_NOTES);
  });

  it("in a design, also lists the open comments left on the app it started from", async () => {
    const root = tmpRoot();
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "init");
    const app = await createSession(root, { name: "Design session" });
    for (const n of NOTES) await addNote(app, n);
    const done = await addNote(app, { src: "src/Hero.tsx:9:5", text: "done already" });
    await updateNote(app, done.id, { resolved: true });
    const design = path.join(root, ".inspa", "worktrees", "designs", "one");
    mkdirSync(design, { recursive: true });
    const own = createServer((_req, res) => res.end(JSON.stringify({ notes: [] })));
    await new Promise<void>((r) => own.listen(0, "127.0.0.1", r));
    await writeServerInfo(design, { url: `http://127.0.0.1:${(own.address() as AddressInfo).port}`, pid: process.pid });
    const out = text(await tool.run({}, { root: design }));
    expect(await openComments(design)).toEqual([
      "#3 bigger CTA (src/Hero.tsx:4:5)",
      "#2 use the brand blue here (src/Card.tsx:6:7, route /pricing)",
      "#1 keep the headline on one line (Hero at src/Hero.tsx:4:5, route /)",
    ]);
    own.close();
    expect(out).toMatch(/^Left on the original app, before this design:\n#1 keep the headline on one line/);
    expect(out).not.toContain("done already");
  });

  it("without .inspa/server.json answers the not-running hint, not an error", async () => {
    const r = await tool.run({}, { root: tmpRoot() });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe(NOT_RUNNING);
  });

  it("with a stale server.json (nothing listening) answers the not-running hint", async () => {
    const root = tmpRoot();
    await writeServerInfo(root, { url: "http://127.0.0.1:1", pid: process.pid });
    const r = await tool.run({}, { root });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toBe(NOT_RUNNING);
  });

  it("caps oversized note text to one line of ~300 chars", async () => {
    const long = "word ".repeat(400) + "\nTAIL";
    const r = await tool.run({}, { root: await running([{ id: "x", n: 1, src: "src/A.tsx:1:1", text: long }]) });
    const line = text(r).split("\n")[1]!;
    expect(line).not.toContain("TAIL");
    expect(line).toContain("…");
    const noteText = line.slice("#1 ".length, line.indexOf(" (src/A.tsx"));
    expect(noteText.length).toBeLessThanOrEqual(MAX_NOTE_CHARS);
  });

  it(`shows at most ${MAX_NOTES} notes, newest first`, async () => {
    const many = Array.from({ length: MAX_NOTES + 5 }, (_, i) => ({ id: `n${i + 1}`, n: i + 1, src: "src/A.tsx:1:1", text: `note ${i + 1}` }));
    const lines = text(await tool.run({}, { root: await running(many) })).split("\n");
    expect(lines[1]).toBe(`#${MAX_NOTES + 5} note ${MAX_NOTES + 5} (src/A.tsx:1:1)`);
    expect(lines).toHaveLength(MAX_NOTES + 2);
    expect(lines.at(-1)).toBe(`… 5 older note(s) not shown (cap ${MAX_NOTES}).`);
  });
});
