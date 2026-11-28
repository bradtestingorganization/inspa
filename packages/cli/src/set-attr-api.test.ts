import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createSetAttrApi } from "./set-attr-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

const APP = `export function App() {\n  return (\n    <main>\n      <button type="button"><TrashIcon /></button>\n      <img src="/team.png" alt={caption} />\n    </main>\n  );\n}\n`;
const BUTTON = "src/App.tsx:4:7";
const IMG = "src/App.tsx:5:7";

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-set-attr-api-"));
  await mkdir(path.join(dir, "src"), { recursive: true });
  await writeFile(path.join(dir, "src/App.tsx"), APP);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createSetAttrApi({ root: dir, session, history });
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

const post = (body: unknown) => fetch(base + "/api/set-attr", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const undo = () => fetch(base + "/api/session/undo", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });

describe("/api/set-attr (#505)", () => {
  it("refuses a file outside the designer scope with 403 out-of-scope and leaves it untouched (#737)", async () => {
    await writeFile(path.join(dir, "inspa.config.json"), JSON.stringify({ designerScope: { allow: ["src/components/**"] } }));
    const r = await post({ target: BUTTON, name: "aria-label", value: "Delete" });
    expect(r.status).toBe(403);
    const body = (await r.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: false, reason: "out-of-scope", files: ["src/App.tsx"] });
    expect(body.error).toContain("src/App.tsx is outside the designer scope");
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
  });

  it("reports the attribute with a suggestion, and whether it can be written", async () => {
    const b = (await (await fetch(`${base}/api/set-attr?target=${BUTTON}&name=aria-label`)).json()) as Record<string, unknown>;
    expect(b).toMatchObject({ tag: "button", name: "aria-label", editable: true, suggestion: "Delete", file: "src/App.tsx" });
    const i = (await (await fetch(`${base}/api/set-attr?target=${IMG}&name=alt`)).json()) as Record<string, unknown>;
    expect(i).toMatchObject({ tag: "img", editable: false, current: { kind: "expression", value: "caption" }, suggestion: "Team" });
    expect((await fetch(`${base}/api/set-attr?target=${BUTTON}&name=onClick`)).status).toBe(400);
  });

  it("adds aria-label as one session step; undo restores the file", async () => {
    const res = await post({ target: BUTTON, name: "aria-label", value: "Delete", expect: null, route: "/" });
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ ok: true, files: ["src/App.tsx"], step: 1, message: `Added aria-label "Delete" to <button>`, src: BUTTON });
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP.replace(`<button type="button">`, `<button type="button" aria-label="Delete">`));
    expect(session.current()!.checkpoints[1]).toMatchObject({ kind: "inspector", prompt: body.message, route: "/" });
    expect(history.last()).toMatchObject({ prompt: body.message, files: ["src/App.tsx"] });
    expect((await undo()).status).toBe(200);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
  });

  it("refuses an expression and bad requests without touching the file", async () => {
    const r = await post({ target: IMG, name: "alt", value: "Team" });
    expect(r.status).toBe(422);
    expect(await r.json()).toMatchObject({ ok: false, reason: "expression" });
    expect((await post({ target: BUTTON, name: "href", value: "x" })).status).toBe(400);
    expect((await post({ target: BUTTON, name: "aria-label" })).status).toBe(400);
    expect(await readFile(path.join(dir, "src/App.tsx"), "utf8")).toBe(APP);
  });
});
