/** Follow up on a run (#197) with the fake agent, end to end. What a follow-up inherits is tested in @inspa/agents (#200). */
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runEdit } from "../edit/run.js";
import { FakeAgent } from "./fake.js";
import { planFollowUp, type ParentRun } from "@inspa/agents";
import { buildEditPrompt } from "@inspa/agents";
import type { AgentAdapter, EditResult, EditTask, RunOptions } from "./types.js";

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

    const done = await runEdit({
      root: dir,
      selection: { src: b.targets[0]!, component: "App" },
      prompt: b.prompt,
      agent,
      history: b.history,
      followsRun: b.parentRunId,
      variant: 1,
    }).result;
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
