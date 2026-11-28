import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createReplaceTextApi } from "./replace-text-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

const A = `export const A = () => <h1>Invoices</h1>;\n`;
const B = `export const B = () => <nav aria-label="Invoices menu">{"Invoices"}</nav>;\n`;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-replace-api-"));
  await mkdir(path.join(dir, "src"));
  await writeFile(path.join(dir, "src/A.tsx"), A);
  await writeFile(path.join(dir, "src/B.tsx"), B);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createReplaceTextApi({ root: dir, session, history });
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

const post = (body: unknown) => fetch(base + "/api/replace-text", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("/api/replace-text (#402)", () => {
  it("lists matches, replaces the ticked ones as one session step, and one undo restores every file", async () => {
    const found = (await (await fetch(`${base}/api/replace-text?find=Invoices&matchCase=1&wholeWord=1`)).json()) as { matches: Array<{ id: string; file: string; kind: string }> };
    expect(found.matches.map((m) => m.file)).toEqual(["src/A.tsx", "src/B.tsx", "src/B.tsx"]);
    const ids = found.matches.filter((m) => !(m.file === "src/B.tsx" && m.kind === "jsx-text")).map((m) => m.id);
    expect(ids).toHaveLength(2);

    const res = await post({ find: "Invoices", replace: "Bills", matchCase: true, wholeWord: true, ids, route: "/invoices" });
    const body = (await res.json()) as { ok: boolean; files: string[]; count: number; step: number; message: string; diffs: unknown[] };
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["src/A.tsx", "src/B.tsx"], count: 2, step: 1, message: `Replace "Invoices" → "Bills" (2 in 2 files)` });
    expect(body.diffs).toHaveLength(2);
    expect(await readFile(path.join(dir, "src/A.tsx"), "utf8")).toBe(`export const A = () => <h1>Bills</h1>;\n`);
    expect(await readFile(path.join(dir, "src/B.tsx"), "utf8")).toBe(`export const B = () => <nav aria-label="Bills menu">{"Invoices"}</nav>;\n`);
    const s = session.current()!;
    expect(s.checkpoints).toHaveLength(2);
    expect(s.checkpoints[1]).toMatchObject({ kind: "text", prompt: body.message, route: "/invoices" });
    expect(history.last()).toMatchObject({ prompt: body.message, files: ["src/A.tsx", "src/B.tsx"] });

    const undo = await fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(undo.status).toBe(200);
    expect(await readFile(path.join(dir, "src/A.tsx"), "utf8")).toBe(A);
    expect(await readFile(path.join(dir, "src/B.tsx"), "utf8")).toBe(B);
  });

  it("refuses a stale id, an empty tick list and a bad body", async () => {
    expect((await post({ find: "Invoices", replace: "Bills", ids: ["src/A.tsx:9:9#0"] })).status).toBe(422);
    expect((await post({ find: "Invoices", replace: "Bills", ids: [] })).status).toBe(422);
    expect((await post({ find: "", replace: "Bills" })).status).toBe(400);
    expect((await post({ find: "Nope", replace: "Bills" })).status).toBe(422);
    expect(await readFile(path.join(dir, "src/A.tsx"), "utf8")).toBe(A);
  });
});
