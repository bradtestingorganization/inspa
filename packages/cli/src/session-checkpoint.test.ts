// Record step (#990): POST /api/session/checkpoint, with real git and the request guard in front.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as core from "@inspa/core";
import { checkRequest, TOKEN_HEADER } from "./guard.js";
import { createSessionState, type SessionState } from "./session-state.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const TOKEN = "t".repeat(48);
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let state: SessionState;

async function start() {
  state = createSessionState(repo, { resume: false });
  let port = -1;
  server = createServer((req, res) => {
    const denied = checkRequest(req, port, TOKEN);
    if (denied) {
      res.writeHead(denied.status, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: denied.error }));
    }
    if (!state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
}

type Step = { n: number; kind: string; prompt?: string; summary?: string; src?: string; files?: string[] };
type Body = { ok?: boolean; reason?: string; error?: string; files?: string[]; session?: { cur: number; steps: Step[] } };
const post = async (action: string, body: unknown, headers: Record<string, string> = { [TOKEN_HEADER]: TOKEN }) => {
  const res = await fetch(`${base}/api/session/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Body };
};
const getSession = async () => ((await (await fetch(`${base}/api/session`)).json()) as { session: { cur: number; steps: Step[] } | null }).session;
const note = () => readFile(path.join(repo, "note.txt"), "utf8");

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-session-checkpoint-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  await writeFile(path.join(repo, "note.txt"), "v0\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  await start();
});

afterEach(async () => {
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("POST /api/session/checkpoint (#990)", () => {
  it("records the agent's edits as a named manual step that GET /api/session lists", async () => {
    await state.ensure(); // the designer's session is already open
    await writeFile(path.join(repo, "note.txt"), "denser\n");
    const r = await post("checkpoint", { summary: "Denser invoice table rows", prompt: "make the rows denser", src: "src/App.tsx:7", route: "/invoices" });
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.files).toEqual(["note.txt"]);
    expect(r.body.session!.cur).toBe(1);

    const s = await getSession();
    expect(s!.cur).toBe(1);
    expect(s!.steps[1]).toMatchObject({
      n: 1,
      kind: "manual",
      summary: "Denser invoice table rows",
      prompt: "make the rows denser",
      src: "src/App.tsx:7",
      route: "/invoices",
      files: ["note.txt"],
    });
  });

  it("credits the step to the host and the outside agent, and the session API sends it as `author` (#141)", async () => {
    await state.ensure();
    await writeFile(path.join(repo, "note.txt"), "denser\n");
    const r = await post("checkpoint", { summary: "Denser rows", agent: "claude", model: "claude-sonnet-4-5" });
    expect(r.status).toBe(200);
    const s = (await getSession()) as { steps: Array<Step & { author?: unknown }> } | null;
    expect(s!.steps[1]!.author).toEqual({ person: "T", agent: "claude", model: "claude-sonnet-4-5" });

    // Without an agent (a hand edit recorded from the terminal), only the person.
    await writeFile(path.join(repo, "note.txt"), "by hand\n");
    expect((await post("checkpoint", { summary: "By hand" })).status).toBe(200);
    expect(((await getSession()) as { steps: Array<{ author?: unknown }> }).steps[2]!.author).toEqual({ person: "T" });
    expect((await post("checkpoint", { summary: "Bad", agent: 12 })).status).toBe(400);
  });

  it("answers 409 no-changes when the files equal the current step (and on a session it just started)", async () => {
    const first = await post("checkpoint", { summary: "Nothing yet" });
    expect(first.status).toBe(409);
    expect(first.body.reason).toBe("no-changes");
    expect(first.body.error).toMatch(/starting point/);
    expect(state.current()!.checkpoints).toHaveLength(1);

    await writeFile(path.join(repo, "note.txt"), "v1\n");
    expect((await post("checkpoint", { summary: "One" })).status).toBe(200);
    const again = await post("checkpoint", { summary: "One again" });
    expect(again.status).toBe(409);
    expect(again.body.reason).toBe("no-changes");
    expect(state.current()!.checkpoints).toHaveLength(2);
  });

  it("answers 409 busy while an Inspa edit is running, and records nothing", async () => {
    await state.ensure();
    let editing = true;
    state.alsoBusyWhen(() => editing); // what the edit API registers for its running edit
    await writeFile(path.join(repo, "note.txt"), "v1\n");
    const r = await post("checkpoint", { summary: "Mid-edit" });
    expect(r.status).toBe(409);
    expect(r.body.reason).toBe("busy");
    expect(state.current()!.checkpoints).toHaveLength(1);
    editing = false;
    expect((await post("checkpoint", { summary: "After the edit" })).status).toBe(200);
  });

  it("answers 400 without a summary", async () => {
    const r = await post("checkpoint", { prompt: "no summary" });
    expect(r.status).toBe(400);
    expect(r.body.reason).toBe("invalid-request");
    const bad = await post("checkpoint", { summary: "ok", src: 12 });
    expect(bad.status).toBe(400);
  });

  it("the guard rejects a cross-origin request and records nothing", async () => {
    await state.ensure();
    await writeFile(path.join(repo, "note.txt"), "evil\n");
    const r = await post("checkpoint", { summary: "Sneaky" }, { origin: "https://evil.example" });
    expect(r.status).toBe(403);
    expect(state.current()!.checkpoints).toHaveLength(1);
  });

  it("undo of the recorded step restores the files", async () => {
    await state.ensure();
    await writeFile(path.join(repo, "note.txt"), "agent edit\n");
    await writeFile(path.join(repo, "added.txt"), "new file\n");
    expect((await post("checkpoint", { summary: "Agent change" })).status).toBe(200);

    const u = await post("undo", {});
    expect(u.status).toBe(200);
    expect(u.body.session!.cur).toBe(0);
    expect(await note()).toBe("v0\n");
    await expect(readFile(path.join(repo, "added.txt"), "utf8")).rejects.toThrow();
    expect(await core.handEditedFiles(state.current()!)).toEqual([]);

    expect((await post("redo", {})).status).toBe(200);
    expect(await note()).toBe("agent edit\n");
  });
});
