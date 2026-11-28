import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkpoint, EditHistory } from "@inspa/core";
import { createRevertElementApi } from "./revert-element-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

const APP = `import "./App.css";\n\nexport function App() {\n  return (\n    <main>\n      <h1 className="title">Invoices</h1>\n      <p>Hello</p>\n    </main>\n  );\n}\n`;
const CSS = `.title {\n  color: red;\n}\n`;
const H1 = "src/App.tsx:6:7";
const P = "src/App.tsx:7:7";

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-revert-api-"));
  await mkdir(path.join(dir, "src"), { recursive: true });
  await writeFile(path.join(dir, "src/App.tsx"), APP);
  await writeFile(path.join(dir, "src/App.css"), CSS);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createRevertElementApi({ root: dir, session, history });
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

const get = async (target: string) => (await (await fetch(`${base}/api/revert-element?target=${encodeURIComponent(target)}`)).json()) as Record<string, unknown>;
const post = (body: unknown) => fetch(base + "/api/revert-element", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("/api/revert-element (#470)", () => {
  it("is unchanged before a session exists", async () => {
    expect(await get(H1)).toMatchObject({ changed: false, reason: "no-session" });
    const res = await post({ target: H1 });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ reason: "no-session" });
  });

  it("resets one element (JSX + its CSS rule) as one step, keeps the other edit, and undo brings it back", async () => {
    const s = await session.ensure();
    const edited = APP.replace(">Invoices<", ">Bills<").replace(">Hello<", ">Hi<");
    await writeFile(path.join(dir, "src/App.tsx"), edited);
    await writeFile(path.join(dir, "src/App.css"), CSS.replace("red", "blue"));
    await checkpoint(s, { kind: "text", prompt: "two edits" });

    expect(await get(H1)).toMatchObject({ changed: true, tag: "h1", files: ["src/App.tsx", "src/App.css"] });
    const res = await post({ target: H1, route: "/" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, tag: "h1", src: H1, message: "Reset <h1> to session start", step: 2 });
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP.replace(">Hello<", ">Hi<"));
    expect(await readFile(path.join(dir, "src/App.css"), "utf8")).toBe(CSS);
    expect(s.checkpoints[2]).toMatchObject({ kind: "revert", prompt: "Reset <h1> to session start", route: "/" });
    expect(await get(H1)).toMatchObject({ changed: false, reason: "unchanged" });
    expect(await get(P)).toMatchObject({ changed: true });

    const again = await post({ target: H1 });
    expect(again.status).toBe(422);
    expect(await again.json()).toMatchObject({ reason: "unchanged" });

    await session.act("undo");
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(edited);
  });

  it("refuses an element added in the session", async () => {
    const s = await session.ensure();
    await writeFile(path.join(dir, "src/App.tsx"), APP.replace("      <p>", "      <aside>New</aside>\n      <p>"));
    await checkpoint(s, { kind: "insert", prompt: "add" });
    expect(await get(P)).toMatchObject({ changed: false, reason: "new" });
    const res = await post({ target: P });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ reason: "new" });
  });

  it("rejects a bad body", async () => {
    expect((await post({})).status).toBe(400);
  });
});
