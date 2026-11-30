// Guest runs on host files through the daemon (#198): `POST /api/guest/command` with a real design session, real
// git and the fake agent. A guest's run goes through `/api/edit`'s own path, credited to the guest and sandboxed;
// locks, reviewers and host-only verbs are refused; with `approveEachRun` (default on) it waits for the host's
// `POST /api/runs/approve`; the host leaving stops a running guest run and its ref stays.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, writeAgentControls, type AgentAdapter, type EditTask } from "@inspa/core";
import { createEditApi, type EditApiOptions } from "./edit-api.js";
import { editState } from "./edit-routes/shared.js";
import { guestRunRef } from "./guest-runs.js";
import { createSessionState, type SessionState } from "./session-state.js";
import { startInspaServer } from "./server.js";

const CARD = `export function Card() {
  return (
    <section>
      <h2>Card</h2>
      <p className="lede">plain</p>
    </section>
  );
}
`;
const REL = "src/Card.tsx";
const LEDE = { src: `${REL}:5:7`, component: "Card", tag: "p", text: "plain" };
const GUEST = "Ann Guest";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let state: SessionState;
let api: ReturnType<typeof createEditApi>;
let editOpts: EditApiOptions;
/** Every task the agent was given. */
let tasks: EditTask[];
/** Set: the agent waits on it before it edits (to stop a run mid-flight). */
let gate: Promise<void> | undefined;
let started: (() => void) | undefined;
/** Set: the agent edits first, then waits on `gate` (a run stopped with partial work). */
let writeFirst = false;

const fake = new FakeAgent();
const agent: AgentAdapter = {
  name: "fake",
  run: async (task, o) => {
    tasks.push(task);
    if (gate && writeFirst) {
      const done = await fake.run(task, o);
      started?.();
      await Promise.race([gate, new Promise((r) => o.signal?.addEventListener("abort", r))]);
      return done;
    }
    if (gate) {
      started?.();
      await Promise.race([gate, new Promise((r) => o.signal?.addEventListener("abort", r))]);
    }
    return fake.run(task, o);
  },
};

const post = async (route: string, body: object) => {
  const res = await fetch(`${base}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const envelope = (role: "editor" | "reviewer", name = "runs.enqueue", input: Record<string, unknown> = { selection: LEDE, prompt: "make it pop" }) => ({
  from: { person: GUEST, role },
  command: { name, input, agent: "claude" },
});
const guest = (role: "editor" | "reviewer" = "editor", name?: string, input?: Record<string, unknown>) =>
  post("/api/guest/command", envelope(role, name, input));
/** The session's steps after step 0, with their credit. */
const steps = () => {
  const s = state.current();
  return s ? s.checkpoints.slice(1, s.cur + 1) : [];
};

beforeEach(async () => {
  tasks = [];
  gate = undefined;
  writeFirst = false;
  dir = await mkdtemp(path.join(tmpdir(), "inspa-guest-runs-"));
  repo = path.join(dir, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  await writeFile(path.join(repo, REL), CARD);
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "host@example.com");
  git(repo, "config", "user.name", "Host Person");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  state = createSessionState(repo, { resume: false });
  editOpts = { root: repo, agent: () => agent, session: state };
  api = createEditApi(editOpts);
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!api(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("guest runs on host files (#198) through POST /api/guest/command", () => {
  it("an editor's run on an unlocked element lands a step credited to the guest, in the guest sandbox", async () => {
    writeAgentControls(repo, { guests: { approveEachRun: false } });
    const res = await guest();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, files: [REL] });
    expect(await readFile(path.join(repo, REL), "utf8")).not.toBe(CARD);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.sandbox).toBe("guest");
    const [step] = steps();
    expect(step?.author).toMatchObject({ person: GUEST, agent: "fake" });
    expect(step?.author?.person).not.toBe("Host Person");
  });

  it("a guest run that Ask first holds keeps the guest's credit when the host approves it", async () => {
    writeAgentControls(repo, { approval: { maxFiles: 0 }, guests: { approveEachRun: false } });
    const res = await guest();
    expect(res.status).toBe(200);
    const held = res.body["needsApproval"] as { id: string; reasons: string[] };
    expect(held.reasons).toContain("files");
    expect(steps()).toHaveLength(0);
    const approved = await post("/api/runs/approve", { id: held.id });
    expect(approved).toMatchObject({ status: 200, body: { ok: true, files: [REL] } });
    expect(steps()[0]?.author).toMatchObject({ person: GUEST, agent: "fake" });
  });

  it("a run on a locked element is refused, naming the lock, and nothing runs", async () => {
    writeAgentControls(repo, { lock: `${REL}:5:7`, guests: { approveEachRun: false } });
    const res = await guest();
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ ok: false, code: "locked", lock: `${REL}:5` });
    expect(String(res.body["reason"])).toContain(`${REL}:5`);
    expect(tasks).toHaveLength(0);
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
  });

  it("with approveEachRun (the default) it waits for the host; a guest's approve is refused; the host's starts it", async () => {
    const res = await guest();
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ ok: true, state: "waiting", needsApproval: "host" });
    const id = res.body["id"] as string;
    expect(tasks).toHaveLength(0);
    expect(steps()).toHaveLength(0);
    expect(((await (await fetch(`${base}/api/guest/runs`)).json()) as { runs: unknown[] }).runs).toMatchObject([{ id, state: "waiting", person: GUEST }]);

    const guestApprove = await guest("editor", "runs.approve", { id });
    expect(guestApprove.status).toBe(403);
    expect(guestApprove.body).toMatchObject({ ok: false, code: "host-only" });
    expect(tasks).toHaveLength(0);

    const approved = await post("/api/runs/approve", { id });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ ok: true, files: [REL] });
    expect(tasks[0]!.sandbox).toBe("guest");
    expect(steps()[0]?.author).toMatchObject({ person: GUEST });
  });

  it("the host's reject drops a waiting run, and a lock set while it waited still wins on approve", async () => {
    const first = await guest();
    const rejected = await post("/api/runs/reject", { id: first.body["id"] });
    expect(rejected).toMatchObject({ status: 200, body: { ok: true } });
    expect(await post("/api/runs/approve", { id: first.body["id"] })).toMatchObject({ status: 404 });

    const second = await guest();
    writeAgentControls(repo, { lock: `${REL}:5` });
    const approved = await post("/api/runs/approve", { id: second.body["id"] });
    expect(approved).toMatchObject({ status: 403, body: { code: "locked" } });
    expect(tasks).toHaveLength(0);
  });

  it("a reviewer's run is refused", async () => {
    const res = await guest("reviewer");
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ ok: false, code: "reviewer" });
    expect(tasks).toHaveLength(0);
  });

  it("refuses direct edits for now, bad envelopes, and an input too large to check, without a 500", async () => {
    const direct = await guest("editor", "edit.structure", { op: "delete", srcs: [`${REL}:3:5`] });
    expect(direct).toMatchObject({ status: 403, body: { code: "unknown-command" } });
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);

    let deep: Record<string, unknown> = { src: `${REL}:5` };
    for (let i = 0; i < 20; i++) deep = { x: deep };
    const big = await guest("editor", "runs.enqueue", { selection: LEDE, prompt: "x", deep });
    expect(big.status).toBe(403);
    expect(big.body).toMatchObject({ ok: false, code: "unknown-command" });

    const bad = await post("/api/guest/command", { from: { person: GUEST }, command: { name: "runs.enqueue" } });
    expect(bad.status).toBe(400);
    expect(tasks).toHaveLength(0);
  });

  it("the host leaving stops a running guest run; its ref still exists", async () => {
    writeAgentControls(repo, { guests: { approveEachRun: false } });
    gate = new Promise(() => undefined); // never opens: only the stop ends it
    const running = new Promise<void>((r) => (started = r));
    const pending = guest();
    await running;
    const runs = ((await (await fetch(`${base}/api/guest/runs`)).json()) as { runs: Array<{ id: string; state: string }> }).runs;
    expect(runs).toMatchObject([{ state: "running" }]);
    const id = runs[0]!.id;

    const left = await post("/api/guest/host-left", {});
    expect(left).toMatchObject({ status: 200, body: { ok: true, stopped: [id] } });
    const res = await pending;
    expect(res.body).toMatchObject({ ok: false, reason: "cancelled" });
    expect(git(repo, "rev-parse", "--verify", guestRunRef(id))).toMatch(/^[0-9a-f]{40}$/);
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
    expect(steps()).toHaveLength(0);
    // Not an Ask first held run.
    expect(((await (await fetch(`${base}/api/runs/held`)).json()) as { runs: unknown[] }).runs).toEqual([]);
    expect(((await (await fetch(`${base}/api/guest/runs`)).json()) as { runs: unknown[] }).runs).toEqual([]);
  });

  /** Start a guest run whose agent has written its change and then waits: returns its id and the pending answer. */
  const runWithPartialWork = async () => {
    writeAgentControls(repo, { guests: { approveEachRun: false } });
    writeFirst = true;
    gate = new Promise(() => undefined); // never opens: only the stop ends it
    const running = new Promise<void>((r) => (started = r));
    const pending = guest();
    await running;
    const runs = ((await (await fetch(`${base}/api/guest/runs`)).json()) as { runs: Array<{ id: string }> }).runs;
    expect(await readFile(path.join(repo, REL), "utf8")).not.toBe(CARD);
    return { id: runs[0]!.id, pending };
  };
  /** The run's ref holds the guest's change on top of the step it started from, as Inspa, never as the host. */
  const expectWorkOnRef = (id: string) => {
    const ref = guestRunRef(id);
    expect(git(repo, "show", `${ref}:${REL}`)).toContain("data-inspa-edit");
    expect(git(repo, "rev-parse", `${ref}^`)).toBe(state.current()!.checkpoints[0]!.sha);
    expect(git(repo, "log", "-1", "--format=%an <%ae>|%cn", ref)).toBe("Inspa <inspa@localhost>|Inspa");
    expect(git(repo, "log", "-1", "--format=%B", ref)).toContain(`Guest: ${GUEST}`);
  };

  it("the host leaving keeps a stopped run's partial work on its ref and puts the host's files back", async () => {
    const { id, pending } = await runWithPartialWork();
    const left = await post("/api/guest/host-left", {});
    expect(left).toMatchObject({ status: 200, body: { ok: true, stopped: [id] } });
    expect((await pending).body).toMatchObject({ ok: false, reason: "cancelled" });
    expectWorkOnRef(id);
    // Nothing of the guest's half-done change stays in the host's tree or lands as a step.
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
    expect(git(repo, "status", "--short")).toBe("");
    expect(steps()).toHaveLength(0);
    expect(git(repo, "log", "-1", "--format=%an", "HEAD")).toBe("Host Person");
  });

  it("the daemon closing (the host quits) stops a running guest run, which keeps its work on its ref", async () => {
    const { id, pending } = await runWithPartialWork();
    expect(await editState(editOpts).guestsLeave!()).toEqual([id]);
    expect((await pending).body).toMatchObject({ ok: false, reason: "cancelled" });
    expectWorkOnRef(id);
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
  });

  it("the host leaving drops a waiting guest run", async () => {
    const res = await guest();
    expect(api.hostLeftGuests()).toEqual([res.body["id"]]);
    expect(await post("/api/runs/approve", { id: res.body["id"] })).toMatchObject({ status: 404 });
  });
});

describe("host leaves (#198): the daemon closing", () => {
  it("stops a running guest run before the server goes, and the run keeps its work on its ref", async () => {
    writeAgentControls(repo, { guests: { approveEachRun: false } });
    writeFirst = true;
    gate = new Promise(() => undefined);
    const running = new Promise<void>((r) => (started = r));
    const daemon = await startInspaServer({
      uiDir: fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url)),
      appUrl: "http://127.0.0.1:9/",
      port: 0,
      edit: { root: repo, agent: () => agent, session: state },
    });
    let closed = false;
    try {
      const pending = fetch(new URL("/api/guest/command", daemon.url), {
        method: "POST",
        headers: { "content-type": "application/json", origin: new URL(daemon.url).origin },
        body: JSON.stringify(envelope("editor")),
      }).catch(() => undefined);
      await running;
      const ref = (id: string) => guestRunRef(id);
      const before = git(repo, "for-each-ref", "--format=%(refname)", "refs/inspa/runs/");
      expect(before).toMatch(/guest-/);
      await daemon.close();
      closed = true;
      await pending;
      const name = git(repo, "for-each-ref", "--format=%(refname)", "refs/inspa/runs/")
        .split("\n")
        .find((r) => r.includes("guest-"))!;
      const id = name.slice(ref("").length);
      expect(git(repo, "show", `${ref(id)}:${REL}`)).toContain("data-inspa-edit");
      expect(git(repo, "log", "-1", "--format=%an", ref(id))).toBe("Inspa");
      expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
    } finally {
      if (!closed) await daemon.close();
    }
  });
});
