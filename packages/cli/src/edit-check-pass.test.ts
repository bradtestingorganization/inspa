// The check pass on the edit route (#444, master doc › E15 › RN-11, RN-12): `POST /api/edit` with the fake agent, a
// real design session and real git, and the daemon's event bus. With `checkPass` on, a step that writes a raw hex is
// checked, sent back once with the finding and lands on-system; a step that still fails lands marked; the JSON reply
// and the stream's `done` carry `check`, and the run events carry `run.check` with the on-system score. Off: none.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_STUBBORN_HINT, FakeAgent, type EditResult, type EditTask, type RunOptions } from "@inspa/core";
import { EditReplySchema, EditStreamLineSchema, RunEventSchema, SessionSnapshotSchema, type DaemonEvent } from "@inspa/protocol";
import { createEditApi, type EditApiOptions } from "./edit-api.js";
import { createEventBus } from "./event-bus.js";
import { createSessionState, type SessionState } from "./session-state.js";

// core's fixture: src/App.tsx with an <h1> at 6:7, and src/tokens.css with colour tokens (--color-accent is #4f46e5).
const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const SELECTION = { src: "src/App.tsx:6:7", component: "App", tag: "h1" };
const hex = (s: string) => `#${s}`;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A FakeAgent that keeps every task it was given. */
class CountingAgent extends FakeAgent {
  readonly tasks: EditTask[] = [];
  override run(task: EditTask, opts: RunOptions): Promise<EditResult> {
    this.tasks.push(task);
    return super.run(task, opts);
  }
}

let dir: string | undefined;
let server: Server | undefined;
let state: SessionState | undefined;
let stop: (() => void) | undefined;

afterEach(async () => {
  stop?.();
  if (server?.listening) await new Promise<void>((r) => server!.close(() => r()));
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = server = state = stop = undefined;
});

async function start(extra: Partial<EditApiOptions>) {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-edit-check-"));
  await cp(FIXTURE, dir, { recursive: true });
  await writeFile(path.join(dir, ".gitignore"), ".inspa/\n");
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  const events = createEventBus();
  const seen: DaemonEvent[] = [];
  stop = events.subscribe((f) => seen.push(f.event));
  state = createSessionState(dir, { resume: false, events });
  const agent = new CountingAgent();
  const handle = createEditApi({ root: dir, agent: () => agent, session: state, events, ...extra });
  const s = state;
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname) && !s.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: unknown, accept?: string) =>
    fetch(`${base}/api/edit`, { method: "POST", headers: { "content-type": "application/json", ...(accept ? { accept } : {}) }, body: JSON.stringify(body) });
  const runChecks = (runId: string) => seen.filter((e) => e.type === "run.check" && (e as { runId: string }).runId === runId);
  const app = () => readFile(path.join(dir!, "src/App.tsx"), "utf8");
  /** The design session's steps, as `GET /api/session` answers them (History reads these). */
  const steps = async () => {
    const res = await fetch(`${base}/api/session`);
    return SessionSnapshotSchema.parse(((await res.json()) as { session: unknown }).session).steps;
  };
  return { agent, post, runChecks, app, seen, steps };
}

describe("the edit route with the check pass (#444)", () => {
  it("checks a raw hex, sends the agent back once with the finding, lands on-system, and says so in the reply and run events", async () => {
    const { agent, post, runChecks, app, steps } = await start({ checkPass: true });
    const res = await post({ selection: SELECTION, prompt: `make the title red\n- color: ${hex("4f46e6")}` });
    expect(res.status).toBe(200);
    const body = EditReplySchema.parse(await res.json());

    expect(agent.tasks).toHaveLength(2);
    expect(agent.tasks[0]!.check).toBeUndefined();
    expect(agent.tasks[1]!.check).toMatchObject({
      attempt: 2,
      findings: [{ kind: "off-token", value: hex("4f46e6"), suggestion: "--color-accent", blocking: true }],
    });
    expect(await app()).toContain('color: "var(--color-accent)"');
    expect(await app()).not.toContain(hex("4f46e6"));

    expect(body.files).toEqual(["src/App.tsx"]);
    expect(body.check).toMatchObject({
      retried: true,
      marked: false,
      first: { attempt: 1, passed: false, score: { raw: 1, share: 0 } },
      result: { attempt: 2, passed: true, score: { tokens: 1, raw: 0, share: 1 } },
    });
    expect(body.message).toContain("Check: Checked · on-system 100%.");

    // The run events: the failed first look (retrying), then the one that landed, with its on-system score.
    const checks = runChecks(body.jobId);
    for (const e of checks) expect(RunEventSchema.safeParse(e).success).toBe(true);
    expect(checks).toHaveLength(2);
    expect(checks[0]).toMatchObject({ type: "run.check", retrying: true, check: { attempt: 1, passed: false } });
    expect(checks[1]).toMatchObject({ type: "run.check", check: { attempt: 2, passed: true, score: { share: 1 } } });
    expect(checks[1]).not.toHaveProperty("marked");

    // History: the step it landed as carries the check too.
    const step = (await steps()).find((x) => x.kind === "prompt");
    expect(step?.check).toMatchObject({ retried: true, marked: false, result: { passed: true, score: { share: 1 } } });
  });

  it("lands a step that still fails marked, after exactly one retry", async () => {
    const { agent, post, runChecks, app, steps } = await start({ checkPass: true });
    const res = await post({ selection: SELECTION, prompt: `make the title red ${FAKE_STUBBORN_HINT}\n- color: ${hex("4f46e6")}` });
    expect(res.status).toBe(200);
    const body = EditReplySchema.parse(await res.json());
    expect(agent.tasks).toHaveLength(2);
    expect(await app()).toContain(`color: "${hex("4f46e6")}"`);
    expect(body.check).toMatchObject({ retried: true, marked: true, result: { attempt: 2, passed: false, score: { raw: 1, share: 0 } } });
    expect(body.message).toContain("Landed marked: needs a look.");
    expect(runChecks(body.jobId).at(-1)).toMatchObject({ type: "run.check", marked: true, check: { passed: false } });
    expect((await steps()).find((x) => x.kind === "prompt")?.check).toMatchObject({ marked: true });
  });

  it("carries the check on the streamed done line too", async () => {
    const { post } = await start({ checkPass: true });
    const res = await post({ selection: SELECTION, prompt: `make the title red\n- color: ${hex("4f46e6")}` }, "application/x-ndjson");
    expect(res.status).toBe(200);
    const lines = (await res.text())
      .split("\n")
      .filter(Boolean)
      .map((l) => EditStreamLineSchema.parse(JSON.parse(l)));
    const done = lines.find((l) => l.type === "done");
    expect(done && "check" in done ? done.check : undefined).toMatchObject({ retried: true, marked: false, result: { passed: true, score: { share: 1 } } });
  });

  it("an on-system step is looked at once and not sent back", async () => {
    const { agent, post, runChecks } = await start({ checkPass: true });
    const res = await post({ selection: SELECTION, prompt: "make the title the accent\n- color: var(--color-accent)" });
    const body = EditReplySchema.parse(await res.json());
    expect(agent.tasks).toHaveLength(1);
    expect(body.check).toMatchObject({ retried: false, marked: false, result: { attempt: 1, passed: true } });
    expect(runChecks(body.jobId)).toHaveLength(1);
  });

  it("is off unless asked for: one agent call, no check in the reply or the run events", async () => {
    const { agent, post, runChecks, steps } = await start({});
    const res = await post({ selection: SELECTION, prompt: `make the title red\n- color: ${hex("4f46e6")}` });
    const body = EditReplySchema.parse(await res.json());
    expect(agent.tasks).toHaveLength(1);
    expect(body.check).toBeUndefined();
    expect(runChecks(body.jobId)).toHaveLength(0);
    expect((await steps()).find((x) => x.kind === "prompt")).not.toHaveProperty("check");
  });
});
