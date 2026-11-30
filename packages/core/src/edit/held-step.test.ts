import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EditEventSchema, RunFailureSchema, RunStateEventSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  dropHeldEditStep,
  editRunEvents,
  heldEditStepRef,
  heldStepRef,
  holdEditStep,
  listHeldEditSteps,
  makeSelectionToken,
  pruneHeldEditSteps,
  readHeldEditStep,
  runEdit,
  type AgentAdapter,
  type EditEvent,
  type EditJob,
} from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();
const selection = { src: "src/App.tsx:7:7", component: "App" };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-held-step-"));
  await cp(FIXTURE, dir, { recursive: true });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function collect(job: EditJob): Promise<EditEvent[]> {
  const events: EditEvent[] = [];
  for await (const e of job) events.push(e);
  return events;
}

const BROKEN = "export default function App() { return <section>{broken.</section>; }\n";

/** An agent that writes a broken App.tsx (and says so), then fails. `alsoSave`: someone saves another file meanwhile. */
function breaking(alsoSave?: () => Promise<void>): AgentAdapter {
  return {
    name: "breaking",
    async run(_task, opts) {
      await opts.beforeWrite?.("src/App.tsx");
      await writeFile(join(opts.cwd, "src/App.tsx"), BROKEN);
      await opts.afterWrite?.("src/App.tsx");
      opts.onEvent?.({ type: "file-changed", message: "Edited src/App.tsx", file: "src/App.tsx" });
      await alsoSave?.();
      await new Promise((r) => setTimeout(r, 60)); // the landing guard reads the write
      throw new Error("TypeError: broken is not defined");
    },
  };
}

describe("RN-10: a failed edit's step is held back (#443)", () => {
  it("keeps the step on refs/inspa/held-steps/<id>, puts the file back, and carries the failure card", async () => {
    const original = await readFile(join(dir, "src/App.tsx"), "utf8");
    const job = runEdit({ root: dir, selection, prompt: "make it pop", agent: breaking() });
    const events = await collect(job);
    const error = events.at(-1)!;
    expect(error.type).toBe("error");
    if (error.type !== "error") return;
    expect(error.reason).toBe("agent-failed");
    // The session never moves onto broken code: the file is as it was, and nothing is left changed.
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toBe(original);
    expect(error.files).toEqual([]);
    expect(error.failure).toEqual({
      step: 1,
      error: { message: "The breaking agent failed: TypeError: broken is not defined" },
      triedFix: false,
      choices: ["fix", "undo-step", "retry-from-last-good"],
      ref: `refs/inspa/held-steps/${job.id}`,
    });
    expect(RunFailureSchema.safeParse(error.failure).success).toBe(true);
    expect(EditEventSchema.safeParse(error).success).toBe(true);
    // The held step is the broken write, on top of the last good step.
    expect(git("show", `${error.failure!.ref}:src/App.tsx`)).toBe(BROKEN);
    expect(git("rev-parse", `${error.failure!.ref}^`).trim()).toBe(git("rev-parse", "HEAD").trim());
    expect(await readHeldEditStep(dir, job.id)).toBe(git("rev-parse", error.failure!.ref).trim());

    // The run card: run.state failed with the failure (the editor's failure card).
    const toRun = editRunEvents();
    const runEvents = events.flatMap((e) => toRun(e as Parameters<typeof toRun>[0], "2026-11-30T16:00:00.000Z"));
    const failed = runEvents.at(-1)!;
    expect(failed).toMatchObject({ type: "run.state", state: "failed", failure: error.failure });
    expect(RunStateEventSchema.safeParse(failed).success).toBe(true);

    // Undo the step: the held commit goes; the files were already back.
    expect(await dropHeldEditStep(dir, job.id)).toBe(true);
    expect(await readHeldEditStep(dir, job.id)).toBeUndefined();
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toBe(original);
  });

  it("never wipes a person's save made during the run", async () => {
    const theirs = "body { color: red }\n";
    const job = runEdit({
      root: dir,
      selection,
      prompt: "make it pop",
      agent: breaking(() => writeFile(join(dir, "src/saved-by-hand.css"), theirs)),
    });
    const error = await job.result;
    expect(error.type).toBe("error");
    if (error.type !== "error") return;
    expect(await readFile(join(dir, "src/saved-by-hand.css"), "utf8")).toBe(theirs);
    expect(error.files).toEqual(["src/saved-by-hand.css"]);
    expect(error.failure?.ref).toBe(`refs/inspa/held-steps/${job.id}`);
    // Only the agent's write is held.
    expect(git("show", "--name-only", "--format=", error.failure!.ref).trim()).toBe("src/App.tsx");
  });

  it("holds nothing back for a cancelled run or one that changed nothing", async () => {
    const quiet: AgentAdapter = {
      name: "quiet",
      async run() {
        throw new Error("model overloaded");
      },
    };
    const none = await runEdit({ root: dir, selection, prompt: "x", agent: quiet }).result;
    expect(none).toMatchObject({ type: "error", reason: "agent-failed" });
    expect(none.type === "error" && none.failure).toBeUndefined();

    const ac = new AbortController();
    const stopping: AgentAdapter = {
      name: "stopping",
      async run(_task, opts) {
        await writeFile(join(opts.cwd, "src/App.tsx"), BROKEN);
        opts.onEvent?.({ type: "file-changed", message: "Edited", file: "src/App.tsx" });
        ac.abort("stop");
        return new Promise((_, reject) => opts.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      },
    };
    const job = runEdit({ root: dir, selection, prompt: "x", agent: stopping, signal: ac.signal, cancelGraceMs: 10 });
    const stopped = await job.result;
    expect(stopped).toMatchObject({ type: "error", reason: "cancelled" });
    expect(stopped.type === "error" && stopped.failure).toBeUndefined();
    expect(await readHeldEditStep(dir, job.id)).toBeUndefined();
  });

  it("uses the scheduler's held-step refs", () => {
    expect(heldEditStepRef("abc-123")).toBe(heldStepRef("abc-123"));
    expect(() => heldEditStepRef("../x")).toThrow();
  });
});

describe("RN-10 cleanup: held steps no one can pick on are dropped (#443)", () => {
  it("lists the held steps and drops every one the caller does not keep, changing no file", async () => {
    const was = await readFile(join(dir, "src/App.tsx"), "utf8");
    const head = git("rev-parse", "HEAD").trim();
    await holdEditStep(dir, "run-a", new Map([["src/App.tsx", "broken a"]]));
    await holdEditStep(dir, "run-b", new Map([["src/App.tsx", "broken b"]]));
    await holdEditStep(dir, "run-c", new Map([["src/App.tsx", null]]));
    expect((await listHeldEditSteps(dir)).sort()).toEqual(["run-a", "run-b", "run-c"]);

    const dropped = await pruneHeldEditSteps(dir, (id) => id === "run-b");
    expect(dropped.sort()).toEqual(["run-a", "run-c"]);
    expect(await listHeldEditSteps(dir)).toEqual(["run-b"]);
    expect(await readHeldEditStep(dir, "run-a")).toBeUndefined();
    expect(git("show", `${heldEditStepRef("run-b")}:src/App.tsx`)).toBe("broken b");
    // The session and the files never moved.
    expect(git("rev-parse", "HEAD").trim()).toBe(head);
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toBe(was);
    expect(git("status", "--porcelain").trim()).toBe("");

    expect(await pruneHeldEditSteps(dir, () => false)).toEqual(["run-b"]);
    expect(await listHeldEditSteps(dir)).toEqual([]);
    expect(await pruneHeldEditSteps(dir, () => false)).toEqual([]);
  });
});

describe("RN-10 fix: a run starts from the held step (#443)", () => {
  const FIXED = "export function App() {\n  return <section>fixed</section>;\n}\n";
  /** The failed step breaks a line below the selected element, so the selection still holds in it. */
  let HELD = "";
  /** Fail once, so a step is held back; returns the failed run's id. */
  async function holdOne(text?: string): Promise<string> {
    HELD = text ?? (await readFile(join(dir, "src/App.tsx"), "utf8")).replace("3 invoices due", "{broken.}");
    const agent: AgentAdapter = {
      name: "breaking",
      async run(_task, opts) {
        await opts.beforeWrite?.("src/App.tsx");
        await writeFile(join(opts.cwd, "src/App.tsx"), HELD);
        await opts.afterWrite?.("src/App.tsx");
        opts.onEvent?.({ type: "file-changed", message: "Edited src/App.tsx", file: "src/App.tsx" });
        await new Promise((r) => setTimeout(r, 60));
        throw new Error("TypeError: broken is not defined");
      },
    };
    const job = runEdit({ root: dir, selection, prompt: "make it pop", agent });
    const last = (await collect(job)).at(-1)!;
    expect(last.type === "error" && last.failure?.ref).toBe(heldEditStepRef(job.id));
    return job.id;
  }
  /** An agent that notes what the file holds as it starts, then writes `text` (and fails when `fails`). */
  function fixing(text: string, seen: { file?: string; prompt?: string }, fails = false): AgentAdapter {
    return {
      name: "fixing",
      async run(task, opts) {
        seen.file = await readFile(join(opts.cwd, "src/App.tsx"), "utf8");
        seen.prompt = task.prompt;
        await opts.beforeWrite?.("src/App.tsx");
        await writeFile(join(opts.cwd, "src/App.tsx"), text);
        await opts.afterWrite?.("src/App.tsx");
        opts.onEvent?.({ type: "file-changed", message: "Edited src/App.tsx", file: "src/App.tsx" });
        await new Promise((r) => setTimeout(r, 60));
        if (fails) throw new Error("TypeError: still broken");
        return { summary: "Fixed it." };
      },
    };
  }

  it("writes the held files first, tells the agent, and lands the fix as one step from the last good one", async () => {
    const failed = await holdOne();
    const seen: { file?: string; prompt?: string } = {};
    const job = runEdit({
      root: dir,
      selection,
      prompt: "fix it",
      agent: fixing(FIXED, seen),
      fromHeldStep: { runId: failed, error: "broken is not defined" },
    });
    const last = (await collect(job)).at(-1)!;
    expect(last.type).toBe("done");
    if (last.type !== "done") return;
    // The agent started from the held (broken) step, and knew it.
    expect(seen.file).toBe(HELD);
    expect(seen.prompt).toContain("The files already hold the step that failed");
    expect(seen.prompt).toContain("What broke: broken is not defined");
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toBe(FIXED);
    // One step from the last good one: what changed is the fix against HEAD, as one edit.
    expect(last.files).toEqual(["src/App.tsx"]);
    expect(git("diff", "HEAD", "--name-only").trim()).toBe("src/App.tsx");
  });

  it("works from the editor's proven selection (#1754), taken on the last good step, and the element's own line may have changed", async () => {
    const original = await readFile(join(dir, "src/App.tsx"), "utf8");
    const token = makeSelectionToken("src/App.tsx:7:7", original, 7, 7)!;
    expect(token).toContain("#");
    HELD = original.replace('className="summary"', "className={broken.");
    const failed = await holdOne(HELD);
    const seen: { file?: string; prompt?: string } = {};
    const job = runEdit({
      root: dir,
      selection: { src: token, component: "App" },
      prompt: "fix it",
      agent: fixing(FIXED, seen),
      fromHeldStep: { runId: failed },
    });
    const last = (await collect(job)).at(-1)!;
    expect(last.type === "error" ? last.message : last.type).toBe("done");
    expect(seen.file).toBe(HELD);
  });

  it("refuses, putting the files back, when the held step moved the selected element", async () => {
    const original = await readFile(join(dir, "src/App.tsx"), "utf8");
    const failed = await holdOne(`import "./broken";\n${original}`);
    let ran = false;
    const agent: AgentAdapter = {
      name: "never",
      run: async () => {
        ran = true;
        return { summary: "" };
      },
    };
    const last = (await collect(runEdit({ root: dir, selection, prompt: "fix it", agent, fromHeldStep: { runId: failed } }))).at(-1)!;
    expect(last.type === "error" && last.reason).toBe("invalid-request");
    expect(last.type === "error" && last.message).toContain("moved the selected element");
    expect(ran).toBe(false);
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toBe(original);
    expect(await readHeldEditStep(dir, failed)).toBeDefined();
  });

  it("a fix that fails too puts the files back to the last good step and holds its own step", async () => {
    const original = await readFile(join(dir, "src/App.tsx"), "utf8");
    const failed = await holdOne();
    const job = runEdit({ root: dir, selection, prompt: "fix it", agent: fixing("still broken", {}, true), fromHeldStep: { runId: failed } });
    const last = (await collect(job)).at(-1)!;
    expect(last.type).toBe("error");
    if (last.type !== "error") return;
    // The session never moves onto broken code: not the held text, not the fix's.
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toBe(original);
    expect(git("status", "--porcelain").trim()).toBe("");
    expect(last.failure?.ref).toBe(heldEditStepRef(job.id));
    expect(git("show", `${heldEditStepRef(job.id)}:src/App.tsx`)).toBe("still broken");
    expect(git("rev-parse", `${heldEditStepRef(job.id)}^`).trim()).toBe(git("rev-parse", "HEAD").trim());
  });

  it("a cancelled fix puts the held files back too", async () => {
    const original = await readFile(join(dir, "src/App.tsx"), "utf8");
    const failed = await holdOne();
    const ac = new AbortController();
    const seen: { file?: string } = {};
    const waiting: AgentAdapter = {
      name: "waiting",
      async run(_task, opts) {
        seen.file = await readFile(join(opts.cwd, "src/App.tsx"), "utf8");
        ac.abort();
        await new Promise((r) => setTimeout(r, 50));
        throw new Error("stopped");
      },
    };
    const job = runEdit({ root: dir, selection, prompt: "fix it", agent: waiting, fromHeldStep: { runId: failed }, signal: ac.signal, cancelGraceMs: 10 });
    const last = (await collect(job)).at(-1)!;
    expect(last.type === "error" && last.reason).toBe("cancelled");
    expect(seen.file).toBe(HELD);
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toBe(original);
  });

  it("refuses, writing nothing, when a file changed since the step was held, or nothing is held", async () => {
    const failed = await holdOne();
    await writeFile(join(dir, "src/App.tsx"), "someone saved\n");
    let ran = false;
    const agent: AgentAdapter = {
      name: "never",
      run: async () => {
        ran = true;
        return { summary: "" };
      },
    };
    const other = { src: "src/Button.tsx:1:1" };
    const stale = (await collect(runEdit({ root: dir, selection: other, prompt: "fix it", agent, fromHeldStep: { runId: failed } }))).at(-1)!;
    expect(stale.type === "error" && stale.reason).toBe("invalid-request");
    expect(stale.type === "error" && stale.message).toContain("changed since");
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toBe("someone saved\n");
    const none = (await collect(runEdit({ root: dir, selection: other, prompt: "fix it", agent, fromHeldStep: { runId: "no-such-run" } }))).at(-1)!;
    expect(none.type === "error" && none.message).toContain("Nothing of run no-such-run is held back");
    expect(ran).toBe(false);
  });
});
