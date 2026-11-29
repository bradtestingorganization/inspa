/** Follow up on a run (#197): what a follow-up inherits, where it starts, and what its agent is told. */
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runEdit } from "../edit/run.js";
import { FakeAgent } from "./fake.js";
import { FollowUpError, followUpBase, followUpContext, followUpHistory, planFollowUp, type ParentRun } from "./follow-up.js";
import { buildEditPrompt } from "./prompt.js";
import type { AgentAdapter, EditResult, EditTask, RunOptions } from "./types.js";

const parent = (over: Partial<ParentRun> = {}): ParentRun => ({
  id: "run-a",
  sessionId: "s1",
  author: { person: "ana", agent: "claude", model: "claude-sonnet-4-5" },
  prompt: "make the header calmer",
  targets: ["src/App.tsx:7:7", "src/Footer.tsx:3:1"],
  component: "App",
  scope: { files: ["src/App.tsx", "src/Footer.tsx"], elements: ["src/App.tsx:7:7"] },
  lane: "main",
  state: "landed",
  base: "base-sha",
  head: "run-head-sha",
  landedHead: "landed-sha",
  steps: [{ files: ["src/App.tsx"], summary: "Softer header colour and more spacing" }],
  ...over,
});

describe("planFollowUp", () => {
  it("inherits targets, scope, author, model and lane, and starts from the parent's landed head", () => {
    const plan = planFollowUp(parent(), { prompt: "  tighter  " });
    expect(plan).toMatchObject({
      parentRunId: "run-a",
      sessionId: "s1",
      prompt: "tighter",
      author: { person: "ana", agent: "claude", model: "claude-sonnet-4-5" },
      targets: ["src/App.tsx:7:7", "src/Footer.tsx:3:1"],
      scope: { files: ["src/App.tsx", "src/Footer.tsx"], elements: ["src/App.tsx:7:7"] },
      lane: "main",
      state: "ready",
      base: "landed-sha",
    });
  });

  it("does not share the parent's arrays", () => {
    const p = parent();
    const plan = planFollowUp(p, { prompt: "tighter" });
    plan.targets.push("x");
    plan.scope.files.push("y");
    expect(p.targets).toHaveLength(2);
    expect(p.scope.files).toHaveLength(2);
  });

  it("carries marks and mentions of the follow-up itself", () => {
    const marks = [{ n: 1, kind: "box" as const, src: "src/Footer.tsx:3:1" }];
    const mentions = { tokens: [{ name: "--space-2", value: "8px" }], components: [] };
    const plan = planFollowUp(parent(), { prompt: "now the footer too", marks, mentions });
    expect(plan.marks).toEqual(marks);
    expect(plan.mentions).toEqual(mentions);
    expect("marks" in planFollowUp(parent(), { prompt: "x", marks: [] })).toBe(false);
  });

  it("queues behind a parent that is still going, with no base yet", () => {
    for (const state of ["queued", "waiting", "running", "landing"] as const) {
      const plan = planFollowUp(parent({ state, landedHead: undefined }), { prompt: "tighter" });
      expect(plan.state, state).toBe("queued");
      expect(plan.base, state).toBeUndefined();
    }
  });

  it("starts from the run's head ref after a conflict or a stop", () => {
    expect(followUpBase(parent({ state: "conflict", landedHead: undefined }))).toBe("run-head-sha");
    expect(followUpBase(parent({ state: "stopped", landedHead: undefined }))).toBe("run-head-sha");
    // Stopped before its first step: it has no commits of its own, so its base.
    expect(followUpBase(parent({ state: "stopped", head: undefined, landedHead: undefined, steps: [] }))).toBe("base-sha");
  });

  it("refuses a failed parent and an empty prompt", () => {
    expect(() => planFollowUp(parent({ state: "failed" }), { prompt: "tighter" })).toThrow(FollowUpError);
    expect(() => planFollowUp(parent({ state: "conflict", head: undefined }), { prompt: "x" })).toThrow(/nothing to follow up on/);
    try {
      planFollowUp(parent(), { prompt: "   " });
      expect.unreachable();
    } catch (e) {
      expect((e as FollowUpError).reason).toBe("invalid-request");
    }
  });
});

describe("followUpHistory", () => {
  it("is the parent's prompt with its step's files and summary", () => {
    expect(followUpHistory(parent())).toEqual([
      { prompt: "make the header calmer", src: "src/App.tsx:7:7", component: "App", files: ["src/App.tsx"], summary: "Softer header colour and more spacing" },
    ]);
  });

  it("lists several steps newest first, and a run with no step by its prompt alone", () => {
    const two = followUpHistory(parent({ steps: [{ files: ["a.tsx"], summary: "first" }, { files: ["b.tsx"], summary: "second" }] }));
    expect(two.map((s) => [s.prompt, s.summary])).toEqual([
      ["make the header calmer (step 2 of 2)", "second"],
      ["make the header calmer (step 1 of 2)", "first"],
    ]);
    expect(followUpHistory(parent({ steps: [] }))).toEqual([{ prompt: "make the header calmer", src: "src/App.tsx:7:7", component: "App", files: [] }]);
  });

  it("keeps diffs within the history budget", () => {
    const diff = "+x\n".repeat(4000);
    const [step] = followUpHistory(parent({ steps: [{ files: ["a.tsx"], summary: "s", diffs: [{ file: "a.tsx", diff }] }] }), 600);
    expect(Buffer.byteLength(step!.diff ?? "")).toBeLessThan(600);
  });

  it("puts the parent's prompt and step summary in the follow-up's prompt", () => {
    const plan = planFollowUp(parent(), { prompt: "tighter" });
    const prompt = buildEditPrompt({ prompt: plan.prompt, context: { target: { file: "src/App.tsx", line: 7, column: 7 } }, history: plan.history });
    expect(prompt).toContain("Designer's request: tighter");
    expect(prompt).toContain('"make the header calmer"');
    expect(prompt).toContain("Result: Softer header colour and more spacing");
  });
});

describe("followUpContext", () => {
  it("resumes the warm Claude conversation while it is alive, else sends the history", () => {
    expect(followUpContext("claude", { alive: true, tokensChanged: false })).toEqual({ kind: "warm", tokensChanged: false });
    expect(followUpContext("claude", { alive: true, tokensChanged: true })).toEqual({ kind: "warm", tokensChanged: true });
    expect(followUpContext("claude", { alive: false, tokensChanged: false })).toEqual({ kind: "history" });
    expect(followUpContext("claude", undefined)).toEqual({ kind: "history" });
    for (const agent of ["openai", "cursor", "fake"]) expect(followUpContext(agent, { alive: true, tokensChanged: false })).toEqual({ kind: "history" });
  });

  it("a warm follow-up does not resend unchanged tokens", () => {
    const task: EditTask = {
      prompt: "tighter",
      context: { target: { file: "src/App.tsx", line: 7 }, tokens: [{ name: "--space-2", value: "8px" }] },
    };
    const ctx = followUpContext("claude", { alive: true, tokensChanged: false });
    const warm = buildEditPrompt(task, ctx.kind === "warm" ? { followUp: { tokensChanged: ctx.tokensChanged } } : {});
    expect(warm).not.toContain("--space-2");
    expect(buildEditPrompt(task, { followUp: { tokensChanged: true } })).toContain("--space-2");
  });
});

describe("follow-up with the fake agent", () => {
  const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
  let dir: string;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString().trim();
  const commit = (msg: string) => {
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", msg);
    return git("rev-parse", "HEAD");
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "inspa-follow-up-"));
    await cp(FIXTURE, dir, { recursive: true });
    git("init", "-q");
    commit("init");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** The fake agent, keeping the prompt each run was given. */
  class Recording implements AgentAdapter {
    readonly name = "fake";
    readonly prompts: string[] = [];
    /** Each run's own id and the run it follows, as the adapter got them. */
    readonly runs: Array<{ runId?: string; followsRun?: string }> = [];
    private readonly inner = new FakeAgent();
    run(task: EditTask, opts: RunOptions): Promise<EditResult> {
      this.prompts.push(buildEditPrompt(task));
      this.runs.push({ runId: opts.runId, followsRun: task.followsRun });
      return this.inner.run(task, opts);
    }
  }

  it("run A lands a step; its follow-up B starts from A's head with A's targets, and lands as a second step", async () => {
    const agent = new Recording();
    const selection = { src: "src/App.tsx:7:7", component: "App" };
    const base = git("rev-parse", "HEAD");
    const a = await runEdit({ root: dir, selection, prompt: "make it pop", agent }).result;
    expect(a).toMatchObject({ type: "done", files: ["src/App.tsx"] });
    if (a.type !== "done") return;
    const landedA = commit("step 1: make it pop");

    const runA: ParentRun = {
      id: a.jobId,
      author: { agent: agent.name },
      prompt: "make it pop",
      targets: [selection.src],
      component: selection.component,
      scope: { files: a.files, elements: [selection.src] },
      lane: "main",
      state: "landed",
      base,
      head: landedA,
      landedHead: landedA,
      steps: [{ files: a.files, ...(a.summary ? { summary: a.summary } : {}) }],
    };
    const b = planFollowUp(runA, { prompt: "tighter" });
    expect(b).toMatchObject({ parentRunId: a.jobId, base: landedA, targets: [selection.src], state: "ready" });
    expect(git("rev-parse", "HEAD")).toBe(b.base);

    const done = await runEdit({ root: dir, selection: { src: b.targets[0]!, component: "App" }, prompt: b.prompt, agent, history: b.history, followsRun: b.parentRunId, variant: 1 }).result;
    expect(done).toMatchObject({ type: "done", files: ["src/App.tsx"] });
    const landedB = commit("step 2: tighter");
    expect(git("rev-list", "--count", `${base}..${landedB}`)).toBe("2");

    expect(agent.prompts).toHaveLength(2);
    expect(agent.prompts[1]).toContain("Designer's request: tighter");
    expect(agent.prompts[1]).toContain('"make it pop"');
    if (a.summary) expect(agent.prompts[1]).toContain(`Result: ${a.summary}`);
    // The adapter learns each run's id (the edit's jobId) and which run B follows.
    expect(agent.runs).toEqual([
      { runId: a.jobId, followsRun: undefined },
      { runId: done.jobId, followsRun: a.jobId },
    ]);
  });
});
