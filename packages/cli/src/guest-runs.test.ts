// Guest runs on host files through the daemon (#198): `POST /api/guest/command` with a real design session, real
// git and the fake agent. A guest's run goes through `/api/edit`'s own path, credited to the guest and sandboxed;
// locks, reviewers and host-only verbs are refused; with `approveEachRun` (default on) it waits for the host's
// `POST /api/runs/approve`; the host leaving stops a running guest run and its ref stays. A guest's direct edit goes to
// its own route (the daemon's composed edit routes), inside the host's locks at admission and at write time, credited
// to the guest.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, writeAgentControls, type AgentAdapter, type EditTask } from "@inspa/core";
import { findCommand, GuestRefusalSchema, RunEventSchema, type DaemonEvent } from "@inspa/protocol";
import { createEditApi, type EditApiOptions } from "./edit-api.js";
import { createEventBus } from "./event-bus.js";
import { createEditRoutes, EDIT_ROUTES } from "./edit-routes.js";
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
/** What the event socket carried (#12): the run events of every edit. */
let seen: DaemonEvent[];
let editOpts: EditApiOptions;
/** Every task the agent was given. */
let tasks: EditTask[];
/** Set: the agent waits on it before it edits (to stop a run mid-flight). */
let gate: Promise<void> | undefined;
let started: (() => void) | undefined;
/** Set: the agent edits first, then waits on `gate` (a run stopped with partial work). */
let writeFirst = false;
/** The agents guests chose, as `EditApiOptions.guestAgent` was asked for them. */
let picked: string[];
/** Set: the adapter for a guest's chosen agent (default: the fake `agent` below, which every edit here runs). */
let guestAdapter: ((name: string) => AgentAdapter) | undefined;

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
/** An editor's `runs.enqueue`, with the agent they chose (none: the host's). */
const enqueue = (input: Record<string, unknown>, agent?: string) => ({
  from: { person: GUEST, role: "editor" },
  command: { name: "runs.enqueue", input, ...(agent ? { agent } : {}) },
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
  picked = [];
  guestAdapter = undefined;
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
  seen = [];
  const events = createEventBus();
  events.subscribe((f) => void seen.push(f.event));
  editOpts = {
    events,
    root: repo,
    agent: () => agent,
    guestAgent: (name) => (picked.push(name), guestAdapter ? guestAdapter(name) : agent),
    session: state,
  };
  api = createEditApi(editOpts);
  // The daemon's composed edit routes (as server.ts builds them), with this `api` as their `/api/edit`: a guest's
  // direct edit goes to them.
  const routes = createEditRoutes(editOpts, [() => api, ...EDIT_ROUTES.filter((f) => f !== createEditApi)]);
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!routes(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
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

  it("a guest's `mode` never loosens the host's controls (#1009): the run is held by the host's Ask first all the same", async () => {
    writeAgentControls(repo, { approval: { maxFiles: 0 }, guests: { approveEachRun: false } });
    const saved = await readFile(path.join(repo, ".inspa", "controls.json"), "utf8");
    const res = await guest("editor", "runs.enqueue", { selection: LEDE, prompt: "make it pop", mode: "auto" });
    expect(res.status).toBe(200);
    expect(res.body["needsApproval"]).toMatchObject({ reasons: ["files"], maxFiles: 0 });
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
    expect(await readFile(path.join(repo, ".inspa", "controls.json"), "utf8")).toBe(saved);
  });

  it("a guest run held by Ask first is the guest's on its card, and its approval card names the guest and the sandbox (RN-5)", async () => {
    writeAgentControls(repo, { approval: { maxFiles: 0 }, guests: { approveEachRun: false } });
    const res = await guest();
    const held = res.body["needsApproval"] as { id: string };
    const created = seen.find((e) => e.type === "run.created" && e.runId === held.id);
    expect(created).toMatchObject({ author: { person: GUEST } });
    const waiting = seen.find((e) => e.type === "run.state" && e.runId === held.id && e.state === "waiting");
    expect(waiting).toMatchObject({ needsApproval: { id: held.id }, guest: { person: GUEST, sandbox: "guest" } });
    expect(RunEventSchema.safeParse(waiting).success).toBe(true);
  });

  it("the host's own held run carries no guest", async () => {
    writeAgentControls(repo, { approval: { maxFiles: 0 } });
    const res = await post("/api/edit", { selection: LEDE, prompt: "make it pop" });
    const held = res.body["needsApproval"] as { id: string };
    const waiting = seen.find((e) => e.type === "run.state" && e.runId === held.id && e.state === "waiting");
    expect(waiting).toMatchObject({ needsApproval: { id: held.id } });
    expect(waiting).not.toHaveProperty("guest");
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

  it("runs on the agent the guest chose and credits it", async () => {
    writeAgentControls(repo, { guests: { approveEachRun: false } });
    // The guest's pick, as the host's daemon builds it (core getGuestAgent), here a fake that answers to that name.
    guestAdapter = (name) => ({ name, run: (task, o) => agent.run(task, o) });
    const res = await post("/api/guest/command", enqueue({ selection: LEDE, prompt: "make it pop" }, "openai"));
    expect(res.status).toBe(200);
    expect(picked).toEqual(["openai"]);
    expect(steps()[0]?.author).toMatchObject({ person: GUEST, agent: "openai" });
  });

  it("a guest run that names no agent runs the host's", async () => {
    writeAgentControls(repo, { guests: { approveEachRun: false } });
    guestAdapter = (name) => ({ name, run: (task, o) => agent.run(task, o) });
    const res = await post("/api/guest/command", enqueue({ selection: LEDE, prompt: "make it pop" }));
    expect(res.status).toBe(200);
    expect(picked).toEqual([]);
    expect(steps()[0]?.author).toMatchObject({ person: GUEST, agent: "fake" });
  });

  it("a held run starts on the guest's agent when the host approves it", async () => {
    guestAdapter = (name) => ({ name, run: (task, o) => agent.run(task, o) });
    const res = await post("/api/guest/command", enqueue({ selection: LEDE, prompt: "make it pop" }, "cursor"));
    expect(res.status).toBe(202);
    expect(picked).toEqual([]);
    expect(await post("/api/runs/approve", { id: res.body["id"] })).toMatchObject({ status: 200, body: { ok: true } });
    expect(picked).toEqual(["cursor"]);
    expect(steps()[0]?.author).toMatchObject({ person: GUEST, agent: "cursor" });
  });

  it("an agent the host can't run is a bad request: nothing runs and nothing waits for the host", async () => {
    const res = await post("/api/guest/command", enqueue({ selection: LEDE, prompt: "make it pop" }, "gpt"));
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(String(res.body["error"])).toContain('"gpt"');
    expect(tasks).toHaveLength(0);
    expect(picked).toHaveLength(0);
    expect(((await (await fetch(`${base}/api/guest/runs`)).json()) as { runs: unknown[] }).runs).toEqual([]);
  });

  it("a reviewer's run is refused", async () => {
    const res = await guest("reviewer");
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ ok: false, code: "reviewer" });
    expect(tasks).toHaveLength(0);
  });

  it("refuses bad envelopes, and an input too large to check, without a 500", async () => {
    let deep: Record<string, unknown> = { src: `${REL}:5` };
    for (let i = 0; i < 20; i++) deep = { x: deep };
    const big = await guest("editor", "runs.enqueue", { selection: LEDE, prompt: "x", deep });
    expect(big.status).toBe(403);
    expect(big.body).toMatchObject({ ok: false, code: "bad-envelope" });
    expect(GuestRefusalSchema.safeParse(big.body).success).toBe(true);

    const bad = await post("/api/guest/command", { from: { person: GUEST }, command: { name: "runs.enqueue" } });
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ ok: false, code: "bad-envelope", reason: "invalid-request" });
    expect(tasks).toHaveLength(0);
  });

  it("a contributor's run always waits for the host, with a held-run record of who, which agent, what and where", async () => {
    // Approval per run is off for editors; a contributor's run is held all the same (PP-10).
    writeAgentControls(repo, { guests: { approveEachRun: false } });
    const also = { src: `${REL}:4:7`, component: "Card", tag: "h2", text: "Card" };
    const res = await post("/api/guest/command", {
      from: { person: "Pat PM", role: "contributor" },
      command: { name: "runs.enqueue", agent: "cursor", input: { selection: { ...LEDE, also: [also] }, prompt: "make it pop" } },
    });
    expect(res.status).toBe(202);
    const record = {
      id: res.body["id"],
      state: "waiting",
      person: "Pat PM",
      role: "contributor",
      agent: "cursor",
      prompt: "make it pop",
      targets: [LEDE.src, also.src],
      files: [REL],
      needsApproval: "host",
    };
    expect(res.body).toMatchObject({ ok: true, state: "waiting", needsApproval: "host", run: record });
    expect(findCommand("POST", "/api/guest/command")?.response.safeParse(res.body).success).toBe(true);
    const listed = (await (await fetch(`${base}/api/guest/runs`)).json()) as { runs: unknown[] };
    expect(listed.runs).toEqual([{ ...record, at: expect.any(String) }]);
    expect(findCommand("GET", "/api/guest/runs")?.response.safeParse(listed).success).toBe(true);
    expect(tasks).toHaveLength(0);

    // The host approves: it runs, credited to the contributor and the agent they chose.
    guestAdapter = (name) => ({ name, run: (task, o) => agent.run(task, o) });
    expect(await post("/api/runs/approve", { id: res.body["id"] })).toMatchObject({ status: 200, body: { ok: true } });
    expect(tasks[0]!.sandbox).toBe("guest");
    expect(steps()[0]?.author).toMatchObject({ person: "Pat PM", agent: "cursor" });
  });

  it("a contributor's direct edit is refused and writes nothing", async () => {
    const res = await post("/api/guest/command", {
      from: { person: "Pat PM", role: "contributor" },
      command: { name: "edit.structure", input: { op: "delete", srcs: [LEDE.src] } },
    });
    expect(res).toMatchObject({ status: 403, body: { ok: false, code: "contributor" } });
    expect(GuestRefusalSchema.safeParse(res.body).success).toBe(true);
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
    expect(steps()).toHaveLength(0);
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

  it("an editor's direct edit goes to its own route, lands one step credited to the guest, and is never held", async () => {
    // approveEachRun is on (the default): it is about agent runs, not direct edits.
    const res = await guest("editor", "edit.structure", { op: "delete", srcs: [LEDE.src] });
    expect(res).toMatchObject({ status: 200, body: { ok: true, op: "delete" } });
    const now = await readFile(path.join(repo, REL), "utf8");
    expect(now).not.toContain("lede");
    expect(now).toContain("<h2>Card</h2>");
    expect(tasks).toHaveLength(0);
    const all = steps();
    expect(all).toHaveLength(1);
    expect(all[0]?.author).toEqual({ person: GUEST });
    expect(JSON.stringify(all[0])).not.toContain("Host Person");

    const text = await guest("editor", "edit.textEdit", { src: `${REL}:4:7`, text: "Hello", expect: "Card" });
    expect(text).toMatchObject({ status: 200, body: { ok: true } });
    expect(await readFile(path.join(repo, REL), "utf8")).toContain("<h2>Hello</h2>");
    expect(steps()[1]?.author).toEqual({ person: GUEST });
    // The host's own direct edit, outside a guest command, is still the host's.
    const own = await post("/api/text-edit", { src: `${REL}:4:7`, text: "Mine", expect: "Hello" });
    expect(own).toMatchObject({ status: 200, body: { ok: true } });
    expect(steps()[2]?.author).toEqual({ person: "Host Person" });
  });

  it("a direct edit on a locked element, or that would take one with it, is refused naming the lock; nothing is written", async () => {
    writeAgentControls(repo, { lock: `${REL}:5:7` });
    const named = await guest("editor", "edit.textEdit", { src: LEDE.src, text: "loud", expect: "plain" });
    expect(named).toMatchObject({ status: 403, body: { ok: false, code: "locked", lock: `${REL}:5` } });
    // Deleting the locked element's parent names only the parent.
    const parent = await guest("editor", "edit.structure", { op: "delete", srcs: [`${REL}:3:5`] });
    expect(parent).toMatchObject({ status: 403, body: { ok: false, code: "locked", lock: `${REL}:5` } });
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
    expect(steps()).toHaveLength(0);
    // An unlocked sibling still goes through.
    const sibling = await guest("editor", "edit.textEdit", { src: `${REL}:4:7`, text: "Hi", expect: "Card" });
    expect(sibling).toMatchObject({ status: 200, body: { ok: true } });
    expect(await readFile(path.join(repo, REL), "utf8")).toContain('<p className="lede">plain</p>');
  });

  it.each([
    ["edit.move", { src: LEDE.src, target: `${REL}:4:7`, where: "before" }],
    ["edit.wrap", { items: [{ src: LEDE.src }] }],
    ["edit.unwrap", { src: `${REL}:3:5` }],
    ["edit.link", { src: `${REL}:4:7`, href: "/invoices" }],
    ["edit.insert", { target: `${REL}:4:7`, where: "after", component: { name: "Nope", from: "./Nope" } }],
  ])("%s goes to its route and its answer comes back (never a hang or a 500); a step it lands is the guest's", async (name, input) => {
    writeAgentControls(repo, { guests: { approveEachRun: true } });
    const res = await Promise.race([
      guest("editor", name, input),
      new Promise<never>((_, no) => setTimeout(() => no(new Error(`${name}: no answer`)), 10_000)),
    ]);
    expect(res.status).toBeLessThan(500);
    expect(typeof res.body["ok"]).toBe("boolean");
    if (res.status === 200) {
      expect(await readFile(path.join(repo, REL), "utf8")).not.toBe(CARD);
      expect(steps().at(-1)?.author).toEqual({ person: GUEST });
    } else {
      expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
      expect(steps()).toHaveLength(0);
    }
  });

  it("a write admission can't foresee is still refused at write time: the text lives on a locked line elsewhere", async () => {
    // The h2's text is the constant on line 1, which also holds the locked <i>. Admission sees only the h2 (line 3).
    const TITLE = `const LABEL = "Card"; export const Mark = () => <i>mark</i>;\nexport function Title() {\n  return <h2>{LABEL}</h2>;\n}\n`;
    await writeFile(path.join(repo, "src/Title.tsx"), TITLE);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "title");
    writeAgentControls(repo, { lock: "src/Title.tsx:1:51" });
    const res = await guest("editor", "edit.textEdit", { src: "src/Title.tsx:3:10", text: "Hello", expect: "Card" });
    expect(res).toMatchObject({ status: 403, body: { ok: false, code: "locked", lock: "src/Title.tsx:1" } });
    expect(await readFile(path.join(repo, "src/Title.tsx"), "utf8")).toBe(TITLE);
    expect(steps()).toHaveLength(0);
    // Unlocked, the same edit writes the constant.
    writeAgentControls(repo, { unlock: "src/Title.tsx:1" });
    const open = await guest("editor", "edit.textEdit", { src: "src/Title.tsx:3:10", text: "Hello", expect: "Card" });
    expect(open).toMatchObject({ status: 200, body: { ok: true } });
    expect(await readFile(path.join(repo, "src/Title.tsx"), "utf8")).toContain('const LABEL = "Hello"');
    expect(steps()[0]?.author).toEqual({ person: GUEST });
  });

  it("a reviewer's direct edit, and a guest's undo, are refused; the route's own refusal reaches the guest", async () => {
    const reviewer = await guest("reviewer", "edit.structure", { op: "delete", srcs: [LEDE.src] });
    expect(reviewer).toMatchObject({ status: 403, body: { ok: false, code: "reviewer" } });
    const undo = await guest("editor", "edit.undo", {});
    expect(undo).toMatchObject({ status: 403, body: { ok: false, code: "host-only" } });
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
    // The route answers for itself: deleting the component's root element is its 422 `root`.
    const root = await guest("editor", "edit.structure", { op: "delete", srcs: [`${REL}:3:5`] });
    expect(root.status).toBe(422);
    expect(root.body).toMatchObject({ ok: false });
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
    expect(steps()).toHaveLength(0);
  });

  it("without the daemon's composed routes (a bare edit API), a direct edit is refused, failing closed", async () => {
    const bare = createEditApi({ root: repo, agent: () => agent, session: state });
    const lone = createServer((req, res) => {
      if (!bare(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
    });
    await new Promise<void>((r) => lone.listen(0, "127.0.0.1", r));
    try {
      const res = await fetch(`http://127.0.0.1:${(lone.address() as AddressInfo).port}/api/guest/command`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(envelope("editor", "edit.structure", { op: "delete", srcs: [LEDE.src] })),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ ok: false, code: "unknown-command" });
      expect(await readFile(path.join(repo, REL), "utf8")).toBe(CARD);
    } finally {
      await new Promise<void>((r) => lone.close(() => r()));
    }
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
