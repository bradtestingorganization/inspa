// GET /api/session/diff (#241): a step's diff, and the whole session minus excluded steps,
// with real git. Read-only: the working tree never changes.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as core from "@inspa/core";
import { createSessionState, type SessionState } from "./session-state.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let state: SessionState;

async function start() {
  state = createSessionState(repo, { resume: false });
  server = createServer((req, res) => {
    if (!state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function step(file: string, text: string, prompt: string) {
  const s = await state.ensure();
  await writeFile(path.join(repo, file), text);
  await core.checkpoint(s, { kind: "prompt", prompt });
}

const get = async (q: string) => {
  const res = await fetch(`${base}/api/session/diff${q}`);
  return { status: res.status, body: (await res.json()) as { diffs?: core.FileDiff[]; reason?: string; files?: string[] } };
};
const files = (d?: core.FileDiff[]) => (d ?? []).map((x) => x.file).sort();

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-session-diff-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
});

afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  await rm(dir, { recursive: true, force: true });
});

describe("GET /api/session/diff (#241)", () => {
  it("answers an empty list before the session starts", async () => {
    await start();
    expect(await get("")).toEqual({ status: 200, body: { diffs: [] } });
  });

  it("returns one step's diff, and the whole session without excluded steps", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "title");
    await step("src/Button.tsx", "export const Button = () => <button>Two</button>;\n", "button");
    const status = git(repo, "status", "--porcelain");

    const s2 = await get("?step=2");
    expect(s2.status).toBe(200);
    expect(files(s2.body.diffs)).toEqual(["src/Button.tsx"]);
    expect(s2.body.diffs![0]!.diff).toContain("+export const Button = () => <button>Two</button>;");

    expect(files((await get("")).body.diffs)).toEqual(["src/App.tsx", "src/Button.tsx"]);
    const without1 = await get("?exclude=1");
    expect(files(without1.body.diffs)).toEqual(["src/Button.tsx"]);
    expect(git(repo, "status", "--porcelain")).toBe(status);
  });

  it("409 conflict when a later step builds on an excluded one; 400 for bad steps", async () => {
    await start();
    await step("src/App.tsx", "export const App = () => <h1>One</h1>;\n", "one");
    await step("src/App.tsx", "export const App = () => <h1>One and two</h1>;\n", "two");
    const c = await get("?exclude=1");
    expect(c.status).toBe(409);
    expect(c.body.reason).toBe("conflict");
    expect(c.body.files).toEqual(["src/App.tsx"]);
    expect((await get("?step=0")).status).toBe(400);
    expect((await get("?step=9")).status).toBe(400);
    expect((await get("?exclude=x")).status).toBe(400);
  });
});
