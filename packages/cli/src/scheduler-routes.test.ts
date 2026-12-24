/**
 * The daemon's run scheduler and scope coordinator (#556, scheduler-routes.ts), through the real daemon
 * (`startInspaServer` with a design session): runs.enqueue / runs.cancel / runs.stopAll / runs.reorder and
 * questions.answer over HTTP (runs.enqueue on the fake agent),
 * and the run, queue, question and comment events on its event bus, each a `DaemonEventSchema` event.
 */
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { FakeAgent, listNotes, makeSelectionToken, noteRuntimeSession, writeAgentControls, type RunWork } from "@inspa/core";
import {
  answerQuestionCommand,
  askQuestionCommand,
  cancelRunCommand,
  COMMANDS,
  coordinationCallCommand,
  coordinationTouchCommand,
  DaemonEventSchema,
  editQueuedRunCommand,
  enqueueRunsCommand,
  listQuestionsCommand,
  pauseQueueCommand,
  reorderRunsCommand,
  resumeQueueCommand,
  runInLaneCommand,
  stopAllRunsCommand,
  type DaemonEvent,
} from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createDaemonRuns, SCHEDULER_ROUTE_PATHS } from "./scheduler-routes.js";
import { createEventBus } from "./event-bus.js";
import { tool as askDesigner } from "./mcp/tools/ask-designer.js";
import { startInspaServer, type InspaServer } from "./server.js";
import { createSessionState } from "./session-state.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const component = (name: string) => `export function ${name}() {\n  return <div className="${name.toLowerCase()}">${name}</div>;\n}\n`;

let root: string;
let server: InspaServer;
let session: ReturnType<typeof createSessionState>;
let events: DaemonEvent[];

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-daemon-runs-"));
  mkdirSync(path.join(root, "src"), { recursive: true });
  for (const n of ["A", "B", "C"]) writeFileSync(path.join(root, "src", `${n}.tsx`), component(n));
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  session = createSessionState(root, { resume: false, prReader: null });
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:1/",
    port: 0,
    edit: { root, agent: new FakeAgent(), session },
    fileWatch: false,
  });
  events = [];
  server.events.subscribe((frame) => events.push(frame.event));
});

afterEach(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

async function post(p: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(new URL(p, server.url), {
    method: "POST",
    headers: { "content-type": "application/json", "x-inspa-token": server.token },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

/** A run's work that waits until `release` is called, then writes its file. */
function gate(file: string): { work: RunWork; release: () => void } {
  let release!: () => void;
  const open = new Promise<void>((ok) => (release = ok));
  return {
    release,
    work: async () => {
      await open;
      writeFileSync(path.join(root, file), component("Changed"));
    },
  };
}

const author = { kind: "agent" as const, agent: "fake" };
const until = async (check: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((ok) => setTimeout(ok, 10));
  }
};
const queueEvents = () => events.filter((e): e is Extract<DaemonEvent, { type: "runs.queue" }> => e.type === "runs.queue").map((e) => e.queued);
const pausedEvents = () => events.flatMap((e) => (e.type === "runs.queue" ? [e.paused] : []));

describe("the daemon's run scheduler (#556)", () => {
  it("serves the thirteen commands at the paths the protocol names, all in COMMANDS", () => {
    expect(SCHEDULER_ROUTE_PATHS).toEqual({
      enqueue: enqueueRunsCommand.path,
      cancel: cancelRunCommand.path,
      stopAll: stopAllRunsCommand.path,
      reorder: reorderRunsCommand.path,
      runInLane: runInLaneCommand.path,
      edit: editQueuedRunCommand.path,
      pause: pauseQueueCommand.path,
      resume: resumeQueueCommand.path,
      ask: askQuestionCommand.path,
      questions: listQuestionsCommand.path,
      answer: answerQuestionCommand.path,
      coordinationCall: coordinationCallCommand.path,
      coordinationTouch: coordinationTouchCommand.path,
    });
    for (const c of [
      enqueueRunsCommand,
      cancelRunCommand,
      stopAllRunsCommand,
      reorderRunsCommand,
      runInLaneCommand,
      editQueuedRunCommand,
      pauseQueueCommand,
      resumeQueueCommand,
      askQuestionCommand,
      listQuestionsCommand,
      answerQuestionCommand,
      coordinationCallCommand,
      coordinationTouchCommand,
    ])
      expect(COMMANDS).toContain(c);
    expect(server.runs).toBeDefined();
  });

  it("runs.enqueue asks one prompt over many targets: one agent run per target, each landing as a session step", async () => {
    const { scheduler } = server.runs!;
    const res = await post("/api/runs/enqueue", { prompt: "make it bolder", targets: ["src/A.tsx:2:10", "src/B.tsx:2"] });
    expect(res.status).toBe(200);
    const { runs } = enqueueRunsCommand.response.parse(res.json);
    expect(runs.map((r) => r.targets)).toEqual([["src/A.tsx:2:10"], ["src/B.tsx:2"]]);
    expect(runs.map((r) => r.scope.files)).toEqual([["src/A.tsx"], ["src/B.tsx"]]);
    expect(runs.every((r) => r.author.agent === "fake" && r.prompt === "make it bolder")).toBe(true);
    // Different files: both go at once, and both land.
    await until(() => runs.every((r) => scheduler.get(r.id)?.state === "landed"));
    expect(readFileSync(path.join(root, "src/A.tsx"), "utf8")).not.toBe(component("A"));
    expect(readFileSync(path.join(root, "src/B.tsx"), "utf8")).not.toBe(component("B"));
    expect(readFileSync(path.join(root, "src/C.tsx"), "utf8")).toBe(component("C"));
    // Each run is a step on its own ref.
    for (const r of runs) expect(git(root, "log", "--format=%s", `refs/inspa/runs/${r.id}`).split("\n").length).toBeGreaterThan(1);
    expect(scheduler.get(runs[0]!.id)?.usage).toMatchObject({ inputTokens: 100, outputTokens: 20 });
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success, JSON.stringify(e)).toBe(true);
    const created = events.filter((e) => e.type === "run.created").map((e) => (e as { runId: string }).runId);
    expect(created).toEqual(runs.map((r) => r.id));
  });

  it("runs.enqueue on one file queues the second run behind the first, and both land in order", async () => {
    const { scheduler } = server.runs!;
    const res = await post("/api/runs/enqueue", { prompt: "ask: Every tab? then make it bolder", targets: ["src/A.tsx:2", "src/A.tsx:2:10"] });
    expect(res.status).toBe(200);
    const [first, second] = enqueueRunsCommand.response.parse(res.json).runs;
    expect(first!.state).toBe("running");
    expect(second!.state).toBe("queued");
    // The first run's agent asked the designer (RN-6): it waits on the question, the second waits on it.
    await until(() => scheduler.get(first!.id)?.state === "waiting");
    expect(scheduler.get(second!.id)?.waitingOn).toMatchObject({ runId: first!.id });
    const q = scheduler.get(first!.id)!.question!;
    expect(q.text).toContain("Every tab?");
    expect(scheduler.answer(first!.id, q.questionId, "Yes")).toBe("ok");
    await until(() => scheduler.get(second!.id)?.state === "waiting");
    expect(scheduler.get(first!.id)?.state).toBe("landed");
    scheduler.answer(second!.id, scheduler.get(second!.id)!.question!.questionId, "Yes");
    await until(() => scheduler.get(second!.id)?.state === "landed");
  });

  it("runs.enqueue with a per-run budget stops each run at its ceiling", async () => {
    const { scheduler } = server.runs!;
    const res = await post("/api/runs/enqueue", { prompt: "make it bolder", targets: ["src/C.tsx:2"], budget: { tokens: 50 } });
    expect(res.status).toBe(200);
    const [run] = enqueueRunsCommand.response.parse(res.json).runs;
    expect(run!.budget).toEqual({ tokens: 50 });
    await until(() => scheduler.get(run!.id)?.state === "stopped");
    expect(scheduler.get(run!.id)).toMatchObject({ stopReason: "budget" });
  });

  it("Settings' sessionBudget caps all of the session's runs together: at it the run stops and the queue holds until it is raised", async () => {
    const { scheduler } = server.runs!;
    const put = async (body: unknown) => {
      const res = await fetch(new URL("/api/settings", server.url), {
        method: "PUT",
        headers: { "content-type": "application/json", "x-inspa-token": server.token },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json()) as { settings?: { sessionBudget?: unknown } } };
    };
    expect((await put({ sessionBudget: { tokens: 0 } })).status).toBe(400);
    const saved = await put({ sessionBudget: { tokens: 200 } });
    expect(saved.status).toBe(200);
    expect(saved.json.settings?.sessionBudget).toEqual({ tokens: 200 });
    const enqueue = async (target: string) => {
      const res = await post("/api/runs/enqueue", { prompt: "make it bolder", targets: [target] });
      expect(res.status).toBe(200);
      return enqueueRunsCommand.response.parse(res.json).runs[0]!;
    };
    // The fake agent uses 120 tokens a run: A lands (120 of 200), B takes the session to 240 and stops there.
    const a = await enqueue("src/A.tsx:2");
    await until(() => scheduler.get(a.id)?.state === "landed");
    const b = await enqueue("src/B.tsx:2");
    await until(() => scheduler.get(b.id)?.state === "stopped");
    expect(scheduler.get(b.id)).toMatchObject({ stopReason: "budget" });
    expect(scheduler.get(b.id)?.error).toMatch(/session reached its budget of 200 tokens \(240 used/);
    // Its step is kept on its ref; it did not land.
    expect(git(root, "rev-parse", `refs/inspa/runs/${b.id}`)).toBe(scheduler.get(b.id)?.head);
    // C, on a free file with a free slot, stays queued while the session is at its ceiling.
    const c = await enqueue("src/C.tsx:2");
    expect(c.state).toBe("queued");
    await new Promise((ok) => setTimeout(ok, 300));
    expect(scheduler.get(c.id)?.state).toBe("queued");
    expect(scheduler.get(c.id)?.waitingOn).toBeUndefined();
    // Removing the ceiling in Settings starts it, with no restart.
    expect((await put({ sessionBudget: null })).status).toBe(200);
    await until(() => scheduler.get(c.id)?.state === "landed");
    expect(scheduler.sessionUsage().tokens).toBe(360);
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success, JSON.stringify(e)).toBe(true);
  });

  it("runs.enqueue refuses a bad target and asks none", async () => {
    const { scheduler } = server.runs!;
    for (const target of ["../outside.tsx:1", "src/Missing.tsx:3", "src/A.tsx", "src:1", "/etc/passwd:1"]) {
      const res = await post("/api/runs/enqueue", { prompt: "bolder", targets: ["src/B.tsx:2", target] });
      expect(res, target).toMatchObject({ status: 400, json: { reason: "bad-target" } });
    }
    expect((await post("/api/runs/enqueue", { prompt: "  ", targets: ["src/B.tsx:2"] })).json).toMatchObject({ reason: "invalid-request" });
    expect((await post("/api/runs/enqueue", { prompt: "bolder", targets: [] })).status).toBe(400);
    expect(scheduler.list()).toEqual([]);
  });

  it("runs.enqueue refuses a target in a file that holds a lock, and asks none", async () => {
    writeAgentControls(root, { lock: "src/A.tsx:2" });
    for (const target of ["src/A.tsx:2:10", "src/A.tsx:1", "src/./A.tsx:3"]) {
      const res = await post("/api/runs/enqueue", { prompt: "bolder", targets: ["src/B.tsx:2", target] });
      expect(res, target).toMatchObject({ status: 403, json: { reason: "locked", lock: "src/A.tsx:2" } });
    }
    expect(server.runs!.scheduler.list()).toEqual([]);
    const free = await post("/api/runs/enqueue", { prompt: "bolder", targets: ["src/B.tsx:2"] });
    expect(free.status).toBe(200);
  });

  it("runs.enqueue reads targets through the resolver: in a runtime session a target must be a selection token that holds", async () => {
    const undo = noteRuntimeSession(root);
    try {
      const plain = await post("/api/runs/enqueue", { prompt: "bolder", targets: ["src/B.tsx:2:10"] });
      expect(plain).toMatchObject({ status: 409, json: { reason: "stale-source", why: "no-token" } });
      const token = makeSelectionToken("src/A.tsx:2:10", component("A"), 2, 10)!;
      const stale = makeSelectionToken("src/B.tsx:2:10", component("Old"), 2, 10)!;
      expect(await post("/api/runs/enqueue", { prompt: "bolder", targets: [token, stale] })).toMatchObject({ status: 409, json: { reason: "stale-source" } });
      expect(server.runs!.scheduler.list()).toEqual([]);
      const res = await post("/api/runs/enqueue", { prompt: "make it bolder", targets: [token] });
      expect(res.status).toBe(200);
      const [run] = enqueueRunsCommand.response.parse(res.json).runs;
      // The run names the plain location: the token is the request's proof, not part of the run.
      expect(run!.targets).toEqual(["src/A.tsx:2:10"]);
      expect(run!.scope.files).toEqual(["src/A.tsx"]);
      await until(() => server.runs!.scheduler.get(run!.id)?.state === "landed");
    } finally {
      undo();
    }
  });

  it("runs.enqueue runs the daemon's own edit agent when none is passed (INSPA_AGENT=fake)", async () => {
    await server.close();
    const before = process.env.INSPA_AGENT;
    process.env.INSPA_AGENT = "fake";
    try {
      const session = createSessionState(root, { resume: false, prReader: null });
      server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:1/", port: 0, edit: { root, session }, fileWatch: false });
      const res = await post("/api/runs/enqueue", { prompt: "make it bolder", targets: ["src/C.tsx:2"] });
      expect(res.status).toBe(200);
      const [run] = enqueueRunsCommand.response.parse(res.json).runs;
      expect(run!.author.agent).toBe("fake");
      await until(() => server.runs!.scheduler.get(run!.id)?.state === "landed");
      expect(readFileSync(path.join(root, "src/C.tsx"), "utf8")).not.toBe(component("C"));
    } finally {
      if (before === undefined) delete process.env.INSPA_AGENT;
      else process.env.INSPA_AGENT = before;
    }
  });

  it("runs.enqueue is 503 no-agent when the daemon has no agent (a target is checked first)", async () => {
    const runs = createDaemonRuns({ root, session: () => Promise.reject(new Error("no session")), events: createEventBus() });
    const route = runs.routes.find((r) => r.command.name === "runs.enqueue")!;
    const send = (body: unknown) => {
      const incoming = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { "content-type": "application/json" } });
      return route.handle({ env: { incoming } } as never);
    };
    const throwing = createDaemonRuns({
      root,
      session: () => Promise.reject(new Error("no session")),
      events: createEventBus(),
      agent: () => {
        throw new Error("No agent provider is set up");
      },
    });
    try {
      expect(await send({ prompt: "bolder", targets: ["src/A.tsx:2"] })).toMatchObject([503, { reason: "no-agent" }]);
      const route2 = throwing.routes.find((r) => r.command.name === "runs.enqueue")!;
      const incoming = Object.assign(Readable.from([Buffer.from(JSON.stringify({ prompt: "bolder", targets: ["src/A.tsx:2"] }))]), { headers: {} });
      expect(await route2.handle({ env: { incoming } } as never)).toMatchObject([503, { reason: "no-agent" }]);
      expect(await send({ prompt: "bolder", targets: ["src/Nope.tsx:2"] })).toMatchObject([400, { reason: "bad-target" }]);
      expect(runs.scheduler.list()).toEqual([]);
    } finally {
      await runs.close();
      await throwing.close();
    }
  });

  it("queues overlapping runs, reorders and cancels them over HTTP, and sends run and queue events", async () => {
    const scheduler = server.runs!.scheduler;
    const first = gate("src/A.tsx");
    const holder = scheduler.submit({ id: "run-a", author, prompt: "first", scope: { files: ["src/A.tsx"] }, work: first.work });
    const b = scheduler.submit({ id: "run-b", author, prompt: "second", scope: { files: ["src/A.tsx"] }, work: async () => undefined });
    scheduler.submit({ id: "run-c", author, prompt: "third", scope: { files: ["src/A.tsx"] }, work: async () => undefined });
    await until(() => scheduler.queued().length === 2);
    expect(scheduler.queued()).toEqual(["run-b", "run-c"]);

    const reordered = await post("/api/runs/reorder", { ids: ["run-c"] });
    expect(reordered.status).toBe(200);
    expect(reorderRunsCommand.response.parse(reordered.json).queued).toEqual(["run-c", "run-b"]);
    expect(queueEvents().at(-1)).toEqual(["run-c", "run-b"]);

    const notQueued = await post("/api/runs/reorder", { ids: ["run-a"] });
    expect(notQueued).toMatchObject({ status: 409, json: { reason: "not-queued" } });
    expect(scheduler.queued()).toEqual(["run-c", "run-b"]);
    expect((await post("/api/runs/reorder", { ids: [] })).status).toBe(400);

    const cancelled = await post("/api/runs/cancel", { id: "run-b" });
    expect(cancelled.status).toBe(200);
    expect(cancelRunCommand.response.parse(cancelled.json)).toEqual({ ok: true, id: "run-b" });
    expect((await b.done).state).toBe("stopped");
    expect(queueEvents().at(-1)).toEqual(["run-c"]);
    expect(await post("/api/runs/cancel", { id: "run-b" })).toMatchObject({ status: 409, json: { reason: "not-cancellable" } });
    expect(await post("/api/runs/cancel", { id: "run-nope" })).toMatchObject({ status: 404, json: { reason: "not-found" } });

    first.release();
    expect((await holder.done).state).toBe("landed");
    await until(() => scheduler.get("run-c")?.state === "landed");

    // Every event the daemon sent is a daemon event; the queued run said what it waited for.
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success, JSON.stringify(e)).toBe(true);
    const created = events.filter((e) => e.type === "run.created").map((e) => (e as { runId: string }).runId);
    expect(created).toEqual(expect.arrayContaining(["run-a", "run-b", "run-c"]));
    // RN-3 Waiting: the queued run names the run holding its file.
    const waits = events.flatMap((e) =>
      (e.type === "run.created" || e.type === "run.state") && e.runId === "run-c" && e.state === "queued" && e.waitingOn ? [e.waitingOn] : [],
    );
    expect(waits[0]).toMatchObject({ runId: "run-a", holder: "fake", scope: "A.tsx" });
    const ended = events.filter((e) => e.type === "run.state" && e.runId === "run-b").map((e) => (e as { state: string }).state);
    expect(ended).toContain("stopped");
    expect(queueEvents().at(-1)).toEqual([]);
  });

  it("pauses and resumes the queue and edits a queued run over HTTP; the queue event says when it is paused", async () => {
    const scheduler = server.runs!.scheduler;
    const first = gate("src/C.tsx");
    const holder = scheduler.submit({ id: "run-p", author, prompt: "first", scope: { files: ["src/C.tsx"] }, work: first.work });
    const prompts: string[] = [];
    const queued = scheduler.submit({
      id: "run-q",
      author,
      prompt: "second",
      scope: { files: ["src/C.tsx"] },
      work: async (ctx) => {
        prompts.push(ctx.record().prompt);
      },
    });
    await until(() => scheduler.queued().length === 1);

    const edited = await post("/api/runs/edit", { id: "run-q", prompt: "second, but quieter", budget: { tokens: 1000 } });
    expect(edited.status).toBe(200);
    expect(editQueuedRunCommand.response.parse(edited.json).run).toMatchObject({ id: "run-q", prompt: "second, but quieter", budget: { tokens: 1000 } });
    expect(events.some((e) => e.type === "run.state" && e.runId === "run-q")).toBe(true);
    expect((await post("/api/runs/edit", { id: "run-q", budget: null })).json).toMatchObject({ ok: true });
    expect(scheduler.get("run-q")?.budget).toBeUndefined();
    expect(await post("/api/runs/edit", { id: "run-p", prompt: "too late" })).toMatchObject({ status: 409, json: { reason: "not-queued" } });
    expect(await post("/api/runs/edit", { id: "run-nope", prompt: "p" })).toMatchObject({ status: 404, json: { reason: "not-found" } });
    expect(await post("/api/runs/edit", { id: "run-q" })).toMatchObject({ status: 400, json: { reason: "invalid-request" } });

    const paused = await post("/api/runs/pause");
    expect(paused.status).toBe(200);
    expect(pauseQueueCommand.response.parse(paused.json)).toEqual({ ok: true, paused: true, queued: ["run-q"] });
    expect(pausedEvents().at(-1)).toBe(true);
    expect((await post("/api/runs/pause")).json).toEqual({ ok: true, paused: true, queued: ["run-q"] }); // twice is fine

    first.release();
    expect((await holder.done).state).toBe("landed"); // the going run lands while paused
    await new Promise((ok) => setTimeout(ok, 100));
    expect(scheduler.get("run-q")?.state).toBe("queued"); // free files, free slot: it still waits

    const resumed = await post("/api/runs/resume");
    expect(resumeQueueCommand.response.parse(resumed.json).paused).toBe(false);
    expect(pausedEvents().at(-1)).toBe(false);
    expect((await queued.done).state).toBe("landed");
    expect(prompts).toEqual(["second, but quieter"]);
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success, JSON.stringify(e)).toBe(true);
  });

  it("stops every queued and going run with runs.stopAll", async () => {
    const scheduler = server.runs!.scheduler;
    const going = gate("src/B.tsx");
    const a = scheduler.submit({ id: "run-x", author, prompt: "x", scope: { files: ["src/B.tsx"] }, work: going.work });
    const b = scheduler.submit({ id: "run-y", author, prompt: "y", scope: { files: ["src/B.tsx"] }, work: async () => undefined });
    await until(() => scheduler.queued().length === 1);
    const res = await post("/api/runs/stop-all");
    expect(res.status).toBe(200);
    expect(stopAllRunsCommand.response.parse(res.json).stopped.sort()).toEqual(["run-x", "run-y"]);
    going.release();
    expect((await a.done).state).toBe("stopped");
    expect((await b.done).state).toBe("stopped");
    expect((await post("/api/runs/stop-all")).json).toEqual({ ok: true, stopped: [] });
  });

  it("takes a question from an agent outside Inspa only while an editor is open, and drops it when the agent leaves", async () => {
    const ctx = { root, client: "claude-code" };
    const ask = (signal?: AbortSignal) => askDesigner.run({ text: "Which red?", quickAnswers: ["Brick", "Rose"] }, { ...ctx, ...(signal ? { signal } : {}) });
    const list = async () => {
      const res = await fetch(new URL("/api/questions", server.url), { headers: { "x-inspa-token": server.token } });
      return listQuestionsCommand.response.parse(await res.json()).questions;
    };
    mkdirSync(path.join(root, ".inspa"), { recursive: true });
    writeFileSync(path.join(root, ".inspa", "server.json"), JSON.stringify({ url: server.url, token: server.token, pid: process.pid }));
    expect((await ask()).content[0]).toMatchObject({ text: expect.stringContaining("nobody to ask") });

    const editor = new WebSocket(`ws://127.0.0.1:${server.port}/api/events`, { headers: { "x-inspa-token": server.token } });
    await once(editor, "open");
    try {
      const answer = ask();
      await until(() => events.some((e) => e.type === "question.asked"));
      const [q] = await list();
      expect(q).toMatchObject({ agent: "claude-code", question: "Which red?", options: ["Brick", "Rose"] });
      await post("/api/questions/answer", { questionId: q!.id, answer: "Rose" });
      expect((await answer).content[0]).toMatchObject({ text: "The designer answered: Rose" });

      const left = new AbortController();
      const second = ask(left.signal);
      await until(() => events.filter((e) => e.type === "question.asked").length === 2);
      left.abort();
      await second;
      await until(() => events.some((e) => e.type === "question.answered" && e.answer === undefined));
      expect(await list()).toEqual([]);
    } finally {
      editor.close();
    }
  });

  it("answers an MCP agent's ask_designer through questions.answer, and sends question and comment events", async () => {
    const { coordinator } = server.runs!;
    const asked = coordinator.ask("claude-code", { question: "Every tab, or only All?", options: ["Every tab", "Only All"], elementId: "src/C.tsx:2:10" });
    await until(() => events.some((e) => e.type === "question.asked"));
    const question = events.find((e) => e.type === "question.asked") as Extract<DaemonEvent, { type: "question.asked" }>;
    expect(question.question).toMatchObject({ agent: "claude-code", question: "Every tab, or only All?", elementId: "src/C.tsx:2:10" });

    expect((await post("/api/questions/answer", { questionId: question.question.id, answer: "  " })).status).toBe(400);
    const answered = await post("/api/questions/answer", { questionId: question.question.id, answer: "Only All" });
    expect(answered.status).toBe(200);
    expect(answerQuestionCommand.response.parse(answered.json)).toEqual({ ok: true, questionId: question.question.id });
    expect(await asked).toBe("Only All");
    expect(events).toContainEqual({ type: "question.answered", questionId: question.question.id, answer: "Only All" });
    expect(await post("/api/questions/answer", { questionId: question.question.id, answer: "again" })).toMatchObject({
      status: 404,
      json: { reason: "not-found" },
    });

    const pinned = await coordinator.comment("claude-code", "src/C.tsx:2:10", "This label wraps at 320px.");
    const comments = events.filter((e) => e.type === "comment.created");
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ comment: { agent: "claude-code", elementId: "src/C.tsx:2:10", body: "This label wraps at 320px." } });
    // It is one of the session's comments, which the canvas, the Comments tab and get_comments read.
    expect(await listNotes(await session.ensure())).toMatchObject([
      { id: pinned.id, src: "src/C.tsx:2:10", text: "This label wraps at 320px.", author: "claude" },
    ]);
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success).toBe(true);
  });

  it("an MCP client's claim_scope run shows up as run events; closing the daemon stops it", async () => {
    const { coordinator, scheduler } = server.runs!;
    expect(coordinator.claim("cursor", ["src/A.tsx"])).toMatchObject({ status: "granted" });
    const second = coordinator.claim("claude-code", ["src/A.tsx"]);
    expect(second).toMatchObject({ status: "queued" });
    await until(() => events.some((e) => e.type === "run.created" && e.author?.agent === "claude-code"));
    expect(
      scheduler
        .list()
        .map((r) => r.state)
        .sort(),
    ).toEqual(["queued", "running"]);
    await server.close();
    expect(scheduler.list().every((r) => r.state === "stopped")).toBe(true);
    server = await startInspaServer({ uiDir: fakeUi, appUrl: "http://127.0.0.1:1/", port: 0, fileWatch: false });
    expect(server.runs).toBeUndefined();
  });
});
