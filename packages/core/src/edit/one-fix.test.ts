// RN-10 one fix (#443, master doc › E11 › RN-10: "The agent tries one fix itself first"): with `oneFix`, a step whose
// agent throws is sent back once with the error, on the files as it left them, before any failure shows.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EditEventSchema, RunFailureSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentError } from "@inspa/agents";
import { runEdit, type AgentAdapter, type EditEvent, type EditJob, type EditTask } from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();
const selection = { src: "src/App.tsx:7:7", component: "App" };
const FILE = "src/App.tsx";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-one-fix-"));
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

/**
 * An agent scripted per call: each call rewrites the summary's `<p>` to `text` (an announced write), then throws `fails`
 * when given. `tasks` keeps what each call was asked.
 */
function scripted(calls: Array<{ text: string; fails?: Error }>): AgentAdapter & { tasks: EditTask[] } {
  const tasks: EditTask[] = [];
  return {
    name: "scripted",
    tasks,
    async run(task, opts) {
      tasks.push(task);
      const call = calls[tasks.length - 1];
      if (!call) throw new Error("no more calls scripted");
      const abs = join(opts.cwd, FILE);
      const now = await readFile(abs, "utf8");
      await opts.beforeWrite?.(FILE);
      await writeFile(abs, now.replace(/<p>.*<\/p>/, `<p>${call.text}</p>`));
      await opts.afterWrite?.(FILE);
      opts.onEvent?.({ type: "file-changed", message: `Edited ${FILE}`, file: FILE });
      await new Promise((r) => setTimeout(r, 60)); // the landing guard reads the write
      if (call.fails) throw call.fails;
      return { changedFiles: [FILE], summary: `wrote ${call.text}`, announced: true };
    },
  };
}

const broken = (n: number) => new Error(`TypeError: broken${n} is not defined`);

describe("RN-10: the agent tries one fix itself first (#443)", () => {
  it("the fix is given what the designer answered during the first try, so it doesn't ask again (#1201)", async () => {
    const first = scripted([{ text: "{broken1.}", fails: broken(1) }, { text: "4 invoices due" }]);
    const agent: AgentAdapter & { tasks: EditTask[] } = {
      ...first,
      async run(task, opts) {
        if (!first.tasks.length) await opts.ask?.({ text: "Bold or caps?", quickAnswers: ["Yes", "No"] });
        return first.run(task, opts);
      },
    };
    const ask = async () => "Caps";
    const events = await collect(runEdit({ root: dir, selection, prompt: "make it pop", agent, oneFix: true, ask }));
    expect(events.at(-1)!.type).toBe("done");
    expect(agent.tasks).toHaveLength(2);
    expect(agent.tasks[0]!.answers).toBeUndefined();
    expect(agent.tasks[1]!.answers).toEqual([{ question: "Bold or caps?", answer: "Caps" }]);
  });

  it("a fix that works lands as the one step, with no failure, after exactly two calls", async () => {
    const agent = scripted([{ text: "{broken1.}", fails: broken(1) }, { text: "4 invoices due" }]);
    const events = await collect(runEdit({ root: dir, selection, prompt: "make it pop", agent, oneFix: true }));
    const done = events.at(-1)!;
    expect(done.type).toBe("done");
    expect(agent.tasks).toHaveLength(2);
    // The fix is told what broke, and works on the files as the first try left them.
    expect(agent.tasks[1]!.prompt).toContain("make it pop");
    expect(agent.tasks[1]!.prompt).toContain("TypeError: broken1 is not defined");
    expect(agent.tasks[0]!.prompt).not.toContain("broken1");
    const now = await readFile(join(dir, FILE), "utf8");
    expect(now).toContain("<p>4 invoices due</p>");
    expect(now).not.toContain("broken1");
    // The designer is told, in plain words, that it is trying a fix.
    expect(events.some((e) => e.type === "agent-output" && e.event.type === "status" && /tries one fix/.test(e.event.message))).toBe(true);
    expect(events.some((e) => e.type === "error")).toBe(false);
    if (done.type === "done") expect(done.files).toEqual([FILE]);
    expect(EditEventSchema.safeParse(done).success).toBe(true);
  });

  it("a fix that fails too holds both tries back: files exactly as before, triedFix and the fix's error on the card", async () => {
    const original = await readFile(join(dir, FILE), "utf8");
    const agent = scripted([
      { text: "{broken1.}", fails: broken(1) },
      { text: "{broken2.}", fails: broken(2) },
    ]);
    const job = runEdit({ root: dir, selection, prompt: "make it pop", agent, oneFix: true });
    const events = await collect(job);
    const error = events.at(-1)!;
    expect(error.type).toBe("error");
    if (error.type !== "error") return;
    expect(agent.tasks).toHaveLength(2);
    // The session never moves onto broken code: byte for byte what it was.
    expect(await readFile(join(dir, FILE), "utf8")).toBe(original);
    expect(error.files).toEqual([]);
    expect(error.failure).toEqual({
      step: 1,
      error: { message: "The scripted agent's fix failed too: TypeError: broken2 is not defined" },
      triedFix: true,
      choices: ["fix", "undo-step", "retry-from-last-good"],
      ref: `refs/inspa/held-steps/${job.id}`,
    });
    expect(RunFailureSchema.safeParse(error.failure).success).toBe(true);
    expect(EditEventSchema.safeParse(error).success).toBe(true);
    // The held step is the fix's text (what Fix it continues from), on top of the last good step.
    const held = git("show", `${error.failure!.ref}:${FILE}`);
    expect(held).toContain("<p>{broken2.}</p>");
    expect(git("rev-parse", `${error.failure!.ref}^`).trim()).toBe(git("rev-parse", "HEAD").trim());
  });

  it("after a fix the check pass still looks at the step (RN-11), and sends nothing back: two calls in all", async () => {
    const agent = scripted([{ text: "{broken1.}", fails: broken(1) }, { text: "4 invoices due" }]);
    const done = await runEdit({ root: dir, selection, prompt: "make it pop", agent, oneFix: true, checkPass: true }).result;
    expect(done.type).toBe("done");
    if (done.type !== "done") return;
    expect(done.check).toBeDefined();
    expect(agent.tasks).toHaveLength(2);
  });

  it("without oneFix the first failure is the failure: one call, triedFix false", async () => {
    const agent = scripted([{ text: "{broken1.}", fails: broken(1) }, { text: "4 invoices due" }]);
    const error = await runEdit({ root: dir, selection, prompt: "make it pop", agent }).result;
    expect(agent.tasks).toHaveLength(1);
    expect(error.type).toBe("error");
    if (error.type !== "error") return;
    expect(error.failure?.triedFix).toBe(false);
    expect(error.failure?.error.message).toBe("The scripted agent failed: TypeError: broken1 is not defined");
  });

  it("no fix for an agent that could not run (its error carries a hint), nor for a cancelled run", async () => {
    const cannot = scripted([{ text: "{x}", fails: new AgentError("Not signed in", "auth", "claude", "Sign in to the agent first.") }, { text: "ok" }]);
    const a = await runEdit({ root: dir, selection, prompt: "make it pop", agent: cannot, oneFix: true }).result;
    expect(cannot.tasks).toHaveLength(1);
    expect(a.type).toBe("error");

    const controller = new AbortController();
    const stopped: AgentAdapter & { calls: number } = {
      name: "stopped",
      calls: 0,
      async run(_task, opts) {
        this.calls++;
        controller.abort();
        await new Promise((r) => setTimeout(r, 20));
        if (opts.signal?.aborted) throw new Error("aborted");
        return { summary: "x" };
      },
    };
    const b = await runEdit({ root: dir, selection, prompt: "make it pop", agent: stopped, oneFix: true, signal: controller.signal }).result;
    expect(stopped.calls).toBe(1);
    expect(b.type).toBe("error");
    if (b.type === "error") expect(b.reason).toBe("cancelled");
  });
});
