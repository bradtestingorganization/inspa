import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createIntentionalApi } from "./intentional-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

const APP = `export function App() {\n  return (\n    <main>\n      <h1 style={{ padding: 13, color: "#123456" }}>Invoices</h1>\n      <p>Paid</p>\n    </main>\n  );\n}\n`;
const H1 = "src/App.tsx:4:7";
const MARKED = APP.replace("      <h1 ", "      {/* inspa-ignore-next-line spacing */}\n      <h1 ");

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-intentional-api-"));
  await mkdir(path.join(dir, "src"), { recursive: true });
  await writeFile(path.join(dir, "src/App.tsx"), APP);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createIntentionalApi({ root: dir, session, history });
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

const send = (p: string, body: unknown) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const mark = (body: unknown) => send("/api/intentional", body);
const list = async (srcs: unknown) => (await (await send("/api/intentional/list", { srcs })).json()) as { intentional: Record<string, string[]> };
const undo = () => fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
const file = () => readFile(path.join(dir, "src/App.tsx"), "utf8");

describe("/api/intentional (#1376)", () => {
  it("writes the comment as one session step, the list reads it back, and undo restores the file", async () => {
    expect(await list([H1])).toEqual({ intentional: {} });
    const res = await mark({ target: H1, kind: "spacing", route: "/" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      file: "src/App.tsx",
      src: "src/App.tsx:5:7",
      tag: "h1",
      kind: "spacing",
      how: "comment",
      files: ["src/App.tsx"],
      step: 1,
      message: "Marked the off-system spacing on <h1> as intentional",
    });
    expect(await file()).toBe(MARKED);
    expect(session.current()!.checkpoints[1]).toMatchObject({ kind: "inspector", prompt: body.message, route: "/" });
    expect(history.last()).toMatchObject({ prompt: body.message, files: ["src/App.tsx"] });
    // The element moved down one line; the old place is the comment's line now.
    expect(await list(["src/App.tsx:5:7", "src/App.tsx:6:7", 7, "nonsense"])).toEqual({ intentional: { "src/App.tsx:5:7": ["spacing"] } });

    // A second kind joins the same comment, as its own step.
    const again = await mark({ target: "src/App.tsx:5:7", kind: "color" });
    expect(await again.json()).toMatchObject({ ok: true, src: "src/App.tsx:5:7", how: "kind", step: 2 });
    expect(await file()).toBe(MARKED.replace("spacing */", "spacing color */"));

    expect((await undo()).status).toBe(200);
    expect(await file()).toBe(MARKED);
    expect((await undo()).status).toBe(200);
    expect(await file()).toBe(APP);
  });

  it("refuses what is already marked, bad requests and other methods without touching the file", async () => {
    await writeFile(path.join(dir, "src/App.tsx"), MARKED);
    const r = await mark({ target: "src/App.tsx:5:7", kind: "spacing" });
    expect(r.status).toBe(422);
    expect(await r.json()).toMatchObject({ ok: false, reason: "unchanged" });
    expect((await mark({ target: "src/App.tsx:5:7", kind: "contrast" })).status).toBe(400);
    expect((await mark({ kind: "spacing" })).status).toBe(400);
    expect((await mark({ target: "src/App.tsx:9:9", kind: "spacing" })).status).toBe(422);
    expect((await send("/api/intentional/list", { srcs: "src/App.tsx:5:7" })).status).toBe(400);
    expect((await fetch(base + "/api/intentional")).status).toBe(405);
    expect(await file()).toBe(MARKED);
  });

  it("refuses a file outside the designer scope with 403 and leaves it untouched", async () => {
    await writeFile(path.join(dir, "inspa.config.json"), JSON.stringify({ designerScope: { allow: ["src/components/**"] } }));
    const r = await mark({ target: H1, kind: "spacing" });
    expect(r.status).toBe(403);
    expect(await r.json()).toMatchObject({ ok: false, reason: "out-of-scope" });
    expect(await file()).toBe(APP);
  });
});
