// Fork session (#493): POST /api/session/fork + /switch and GET /api/session/list, with real git.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

async function start(resume = false) {
  state = createSessionState(repo, { resume });
  server = createServer((req, res) => {
    if (!state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function stop() {
  await new Promise<void>((r) => server.close(() => r()));
}

async function step(text: string, prompt: string) {
  const s = await state.ensure();
  await writeFile(path.join(repo, "note.txt"), text);
  await core.checkpoint(s, { kind: "prompt", prompt });
}

type Body = { ok?: boolean; reason?: string; files?: string[]; session?: { id: string; name: string; cur: number; steps: Array<{ n: number; prompt?: string }> } };
const post = async (action: string, body: unknown) => {
  const res = await fetch(`${base}/api/session/${action}`, { method: "POST", body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Body };
};
type Row = { id: string; name: string; steps: number; cur: number; current: boolean; updatedAt: string; forkedFrom?: { id: string; step: number } };
const list = async () => (((await (await fetch(`${base}/api/session/list`)).json()) as { sessions: Row[] }).sessions);
const note = () => readFile(path.join(repo, "note.txt"), "utf8");

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-session-fork-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  await writeFile(path.join(repo, "note.txt"), "v0\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
});

afterEach(async () => {
  if (server?.listening) await stop();
  await rm(dir, { recursive: true, force: true });
});

describe("fork / switch sessions (#493)", () => {
  it("forks from a step, switches the files, lists both, and switches back", async () => {
    await start();
    await step("v1\n", "one");
    await step("v2\n", "two");
    const origId = state.current()!.id;

    const fork = await post("fork", { n: 1 });
    expect(fork.status).toBe(200);
    expect(fork.body.files).toEqual(["note.txt"]);
    expect(fork.body.session!.id).not.toBe(origId);
    expect(fork.body.session!.cur).toBe(1);
    expect(fork.body.session!.steps.map((s) => s.prompt ?? null)).toEqual([null, "one"]);
    expect(await note()).toBe("v1\n");
    expect(state.current()!.id).toBe(fork.body.session!.id);

    await step("fork\n", "other way");
    const rows = await list();
    expect(rows.map((r) => [r.id, r.steps, r.cur, r.current])).toEqual([
      [origId, 2, 2, false],
      [fork.body.session!.id, 2, 2, true],
    ]);
    expect(rows[1]!.forkedFrom).toEqual({ id: origId, step: 1 });

    const back = await post("switch", { id: origId });
    expect(back.status).toBe(200);
    expect(back.body.session!.id).toBe(origId);
    expect(back.body.session!.steps.map((s) => s.prompt ?? null)).toEqual([null, "one", "two"]);
    expect(await note()).toBe("v2\n");

    // Undo in the original doesn't touch the fork.
    expect((await post("undo", {})).status).toBe(200);
    expect(await note()).toBe("v1\n");
    expect((await list()).find((r) => r.id === fork.body.session!.id)!.cur).toBe(2);
    expect((await post("switch", { id: fork.body.session!.id })).status).toBe(200);
    expect(await note()).toBe("fork\n");

    // A restart resumes the session last switched to.
    await stop();
    await start(true);
    await state.ready();
    expect(state.current()!.id).toBe(fork.body.session!.id);
  });

  it("refuses bad requests, hand edits and a busy server; a refused fork leaves no session behind", async () => {
    await start();
    expect((await post("fork", {})).body.reason).toBe("no-session");
    await step("v1\n", "one");
    expect((await post("fork", { n: 7 })).status).toBe(400);
    expect((await post("switch", {})).status).toBe(400);
    expect((await post("switch", { id: "nope-1" })).status).toBe(404);
    expect((await post("switch", { id: state.current()!.id })).body.reason).toBe("same-session");

    await writeFile(path.join(repo, "note.txt"), "by hand\n");
    const r = await post("fork", { n: 0 });
    expect(r.status).toBe(409);
    expect(r.body.reason).toBe("conflict");
    expect(r.body.files).toEqual(["note.txt"]);
    expect(await note()).toBe("by hand\n");
    expect(await list()).toHaveLength(1);

    let busy = true;
    state.alsoBusyWhen(() => busy);
    expect((await post("fork", {})).body.reason).toBe("busy");
    busy = false;
    const ok = await post("fork", { name: "Bolder" });
    expect(ok.status).toBe(200);
    expect(ok.body.session!.name).toBe("Bolder");
  });
});
