import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createSystemApi } from "./system-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const CSS = `:root {\n  --color-ink: #111827;\n  --space-2: 8px;\n  --space-3: 12px;\n  --unused: 2px;\n}\n`;
const SITE = `.card {\n  padding: 13px;\n  color: #111827;\n  margin: var(--space-2);\n}\n`;

let dir: string;
let server: Server;
let base: string;
let session: SessionState;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-system-api-"));
  await writeFile(path.join(dir, "tokens.css"), CSS);
  await writeFile(path.join(dir, "site.css"), SITE);
  await writeFile(path.join(dir, "index.html"), `<link rel="stylesheet" href="tokens.css"><link rel="stylesheet" href="site.css">`);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  const api = createSystemApi({ root: dir, session, history: new EditHistory() });
  server = createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    if (!api(req, res, p) && !session.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

const post = (body: unknown) => fetch(base + "/api/system/fix", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("/api/system (design system health)", () => {
  it("audits a plain tokens.css project in one request", async () => {
    const res = await fetch(base + "/api/system/audit");
    expect(res.status).toBe(200);
    const a = await res.json();
    expect(a.uses["--space-2"]).toEqual({ n: 1, files: ["site.css"] });
    expect(a.uses["--unused"].n).toBe(0);
    expect(a.raw.map((r: { value: string }) => r.value)).toEqual(["13px", "#111827"]);
    expect(a.imports["index.html"]).toEqual(["tokens.css", "site.css"]);
  });

  it("previews a snap without writing, then writes it as one undoable step", async () => {
    const fix = { kind: "snap", items: [{ file: "site.css", line: 2, value: "13px", token: "--space-3" }, { file: "site.css", line: 3, value: "#111827", token: "--color-ink" }] };
    const dry = await post({ ...fix, dryRun: true });
    expect(dry.status).toBe(200);
    expect((await dry.json()).changes).toHaveLength(2);
    expect(await readFile(path.join(dir, "site.css"), "utf8")).toBe(SITE);

    const res = await post({ ...fix, route: "/" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, step: 1, message: "Design system: snapped 2 values to 2 tokens" });
    expect(await readFile(path.join(dir, "site.css"), "utf8")).toContain("padding: var(--space-3);");
    await session.act("undo");
    // git may check the file out with CRLF on Windows
    expect((await readFile(path.join(dir, "site.css"), "utf8")).replace(/\r\n/g, "\n")).toBe(SITE);
  });

  it("refuses removing a used token (422) and a bad fix (400)", async () => {
    const used = await post({ kind: "remove", name: "--space-2" });
    expect(used.status).toBe(422);
    expect(await used.json()).toMatchObject({ ok: false, reason: "in-use" });
    const bad = await post({ kind: "merge", from: "--a" });
    expect(bad.status).toBe(400);
  });
});
