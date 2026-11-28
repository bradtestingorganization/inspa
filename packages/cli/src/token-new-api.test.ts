import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EditHistory } from "@inspa/core";
import { createNewTokenApi } from "./token-new-api.js";
import { createSessionState, type SessionState } from "./session-state.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const CSS = `:root {\n  --color-accent: #2b59ff;\n  --color-ink: #0e0f12;\n\n  --space-1: 4px;\n  --space-2: 8px;\n}\n`;

let dir: string;
let server: Server;
let base: string;
let session: SessionState;
let history: EditHistory;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-new-token-api-"));
  await writeFile(path.join(dir, "tokens.css"), CSS);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "user.name", "T");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "init");
  session = createSessionState(dir);
  history = new EditHistory();
  const api = createNewTokenApi({ root: dir, session, history });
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

const post = (body: unknown) => fetch(base + "/api/tokens/new", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("POST /api/tokens/new (#494)", () => {
  it("adds the token after its group in the tokens file as one tokens step, and undo removes it", async () => {
    const res = await post({ name: "--color-brand-2", value: "#7c3aed", kind: "color", route: "/" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      name: "--color-brand-2",
      value: "#7c3aed",
      tokensFile: "tokens.css",
      message: "Design system: new token --color-brand-2: #7c3aed",
      step: 1,
    });
    expect(await readFile(path.join(dir, "tokens.css"), "utf8")).toBe(CSS.replace("--color-ink: #0e0f12;", "--color-ink: #0e0f12;\n  --color-brand-2: #7c3aed;"));
    const s = await session.ensure();
    expect(s.checkpoints[1]).toMatchObject({ kind: "tokens", prompt: "Design system: new token --color-brand-2: #7c3aed", route: "/" });
    expect(history.last()?.prompt).toBe("Design system: new token --color-brand-2: #7c3aed");

    await session.act("undo");
    expect(await readFile(path.join(dir, "tokens.css"), "utf8")).toBe(CSS);
  });

  it("puts a spacing step after the last spacing token", async () => {
    expect((await post({ name: "--space-3", value: "12px", kind: "spacing" })).status).toBe(200);
    expect(await readFile(path.join(dir, "tokens.css"), "utf8")).toContain("--space-2: 8px;\n  --space-3: 12px;\n}");
  });

  it("refuses a taken name (422) and a bad one (400), writing nothing", async () => {
    const taken = await post({ name: "--space-2", value: "9px" });
    expect(taken.status).toBe(422);
    expect(await taken.json()).toMatchObject({ ok: false, reason: "exists" });
    const bad = await post({ name: "space-3", value: "9px" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ ok: false, reason: "invalid" });
    const notJson = await fetch(base + "/api/tokens/new", { method: "POST", body: "nope" });
    expect(notJson.status).toBe(400);
    expect((await fetch(base + "/api/tokens/new")).status).toBe(405);
    expect(await readFile(path.join(dir, "tokens.css"), "utf8")).toBe(CSS);
  });
});
