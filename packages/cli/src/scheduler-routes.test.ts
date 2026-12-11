/**
 * The daemon's run scheduler and scope coordinator (#556, scheduler-routes.ts), through the real daemon
 * (`startInspaServer` with a design session): runs.cancel / runs.stopAll / runs.reorder and questions.answer over HTTP,
 * and the run, queue, question and comment events on its event bus, each a `DaemonEventSchema` event.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FakeAgent, type RunWork } from "@inspa/core";
import {
  answerQuestionCommand,
  cancelRunCommand,
  COMMANDS,
  DaemonEventSchema,
  reorderRunsCommand,
  stopAllRunsCommand,
  type DaemonEvent,
} from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCHEDULER_ROUTE_PATHS } from "./scheduler-routes.js";
import { startInspaServer, type InspaServer } from "./server.js";
import { createSessionState } from "./session-state.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const component = (name: string) => `export function ${name}() {\n  return <div className="${name.toLowerCase()}">${name}</div>;\n}\n`;

let root: string;
let server: InspaServer;
let events: DaemonEvent[];

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-daemon-runs-"));
  mkdirSync(path.join(root, "src"), { recursive: true });
  for (const n of ["A", "B", "C"]) writeFileSync(path.join(root, "src", `${n}.tsx`), component(n));
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  const session = createSessionState(root, { resume: false, prReader: null });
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

describe("the daemon's run scheduler (#556)", () => {
  it("serves the four commands at the paths the protocol names, all in COMMANDS", () => {
    expect(SCHEDULER_ROUTE_PATHS).toEqual({
      cancel: cancelRunCommand.path,
      stopAll: stopAllRunsCommand.path,
      reorder: reorderRunsCommand.path,
      answer: answerQuestionCommand.path,
    });
    for (const c of [cancelRunCommand, stopAllRunsCommand, reorderRunsCommand, answerQuestionCommand]) expect(COMMANDS).toContain(c);
    expect(COMMANDS.map((c) => c.name)).not.toContain("runs.enqueue");
    expect(server.runs).toBeDefined();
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

    coordinator.comment("claude-code", "src/C.tsx:2:10", "This label wraps at 320px.");
    const comments = events.filter((e) => e.type === "comment.created");
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ comment: { agent: "claude-code", elementId: "src/C.tsx:2:10", body: "This label wraps at 320px." } });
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
