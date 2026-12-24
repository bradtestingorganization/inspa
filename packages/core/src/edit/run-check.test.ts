// The check pass in runEdit (#444, master doc › E15 › RN-11, RN-12), with the FakeAgent on a real git repo: a step
// that writes a raw hex is checked, sent back once with the finding, and lands on-system; a step that still fails
// lands marked; never more than one retry; the score reaches the run events.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type RunCard, RunEventSchema, StepCheckSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_STUBBORN_HINT, FakeAgent } from "../agent/fake.js";
import type { EditResult, EditTask, RunOptions } from "@inspa/agents";
import type { CheckRenderer } from "./check-pass.js";
import type { EditEvent } from "./events.js";
import { editRequests, makeSelectionToken, newEditRequest, resolveSelection } from "../source-resolve.js";
import { findMoved } from "./landing.js";
import { movedSelection, runEdit, type RunEditOptions } from "./run.js";
import { applyRunEvent, editRunEvents } from "./run-events.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
const hex = (s: string) => `#${s}`;

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-check-"));
  await cp(FIXTURE, dir, { recursive: true });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** A FakeAgent that keeps every task it was given. */
class CountingAgent extends FakeAgent {
  readonly tasks: EditTask[] = [];
  override run(task: EditTask, opts: RunOptions): Promise<EditResult> {
    this.tasks.push(task);
    return super.run(task, opts);
  }
}

/** A CountingAgent whose second call (the retry) fails, or waits to be stopped. */
class FailingRetryAgent extends CountingAgent {
  constructor(private readonly how: "throw" | "write-then-throw" | "saved-under" | "hang") {
    super();
  }
  override async run(task: EditTask, opts: RunOptions): Promise<EditResult> {
    if (!task.check) return super.run(task, opts);
    // The retry writes its on-system fix, then the provider goes away mid-run.
    if (this.how === "write-then-throw") {
      await super.run(task, opts);
      throw new Error("the model went away");
    }
    // Someone else saves the selected file while the retry runs, and the retry then also writes outside the selected
    // element: with a save under it, the landing guard cannot keep that apart, so it refuses the retry.
    if (this.how === "saved-under") {
      const app = join(dir, "src/App.tsx");
      await writeFile(app, `${await readFile(app, "utf8")}// saved by someone else\n`, "utf8");
      const result = await super.run(task, opts);
      opts.beforeWrite?.(app);
      await writeFile(app, `// stray line from the retry\n${await readFile(app, "utf8")}`, "utf8");
      opts.afterWrite?.(app);
      return result;
    }
    this.tasks.push(task);
    if (this.how === "throw") return Promise.reject(new Error("the model went away"));
    return new Promise((_, reject) => opts.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  }
}

/** A Tailwind-style agent: its first write pads the title with an arbitrary value, its retry with the token. */
class ArbitraryAgent extends CountingAgent {
  override async run(task: EditTask, opts: RunOptions): Promise<EditResult> {
    this.tasks.push(task);
    const app = join(dir, "src/App.tsx");
    const cls = task.check ? "p-[var(--space-2)]" : "md:p-[8px]";
    const text = (await readFile(app, "utf8")).replace(/<h1[^>]*>/, `<h1 className="${cls}">`);
    opts.beforeWrite?.(app, { text });
    await writeFile(app, text, "utf8");
    opts.afterWrite?.(app);
    opts.onEvent?.({ type: "file-changed", message: "Edited src/App.tsx", file: "src/App.tsx" });
    return { changedFiles: ["src/App.tsx"], summary: `Set ${cls} on the title.`, announced: true };
  }
}

/** Writes a raw colour, and on the retry takes it out again (what a real model did when the nearest token was the old value). */
class UndoingAgent extends CountingAgent {
  override async run(task: EditTask, opts: RunOptions): Promise<EditResult> {
    if (!task.check) return super.run(task, opts);
    this.tasks.push(task);
    const file = task.context.target.file;
    const abs = join(dir, file);
    const text = git("show", `HEAD:${file}`);
    opts.beforeWrite?.(abs, { text });
    await writeFile(abs, text, "utf8");
    opts.afterWrite?.(abs);
    opts.onEvent?.({ type: "file-changed", message: `Edited ${file}`, file });
    return { changedFiles: [file], summary: "Now uses the token.", headline: "Now uses the token", announced: true };
  }
}

const selection = { src: "src/App.tsx:6:7", component: "App" }; // <h1>Invoices</h1>

async function edit(prompt: string, extra: Partial<RunEditOptions> = {}, agent: CountingAgent = new CountingAgent()) {
  const splits: unknown[] = [];
  const job = runEdit({ root: dir, selection, prompt, agent, checkPass: true, onSplit: (s) => splits.push(s), ...extra });
  const events: EditEvent[] = [];
  for await (const e of job) events.push(e);
  const done = events.filter((e) => e.type === "done");
  expect(done, JSON.stringify(events.at(-1))).toHaveLength(1);
  if (done[0]!.type !== "done") throw new Error("no done");
  return { agent, events, done: done[0]!, splits, app: await readFile(join(dir, "src/App.tsx"), "utf8") };
}

describe("runEdit with the check pass", () => {
  it("checks a step that writes a raw hex, sends it back once with the finding, and lands it on-system", async () => {
    const { agent, events, done, splits, app } = await edit(`make the title red\n- color: ${hex("4f46e6")}`);
    expect(agent.tasks).toHaveLength(2);
    expect(agent.tasks[0]!.check).toBeUndefined();
    const retry = agent.tasks[1]!;
    expect(retry.check).toMatchObject({ attempt: 2, findings: [{ kind: "off-token", value: hex("4f46e6"), suggestion: "--color-accent", blocking: true }] });
    expect(retry.prompt).toContain(`1. src/App.tsx line 6: ${hex("4f46e6")} is not a token; use var(--color-accent)`);
    expect(retry.attempt).toBeUndefined(); // a variant's regenerate is something else
    expect(app).toContain('color: "var(--color-accent)"');
    expect(app).not.toContain(hex("4f46e6"));
    // One step: no split, one done, the two calls' usage added up.
    expect(splits).toEqual([]);
    expect(done.files).toEqual(["src/App.tsx"]);
    expect(done.usage).toMatchObject({ provider: "fake", inputTokens: 200, outputTokens: 40 });
    expect(done.findings).toEqual([]);
    const check = StepCheckSchema.parse(done.check);
    expect(check).toMatchObject({
      retried: true,
      marked: false,
      first: { attempt: 1, passed: false },
      result: { attempt: 2, passed: true, score: { tokens: 1, raw: 0, share: 1 } },
    });
    expect(check.first!.score).toEqual({ tokens: 0, components: 0, raw: 1, share: 0 });
    expect(done.summary).toContain("After the check: FakeAgent set");
    expect(done.summary).toContain("Check: Checked · on-system 100%.");
    const status = events.filter((e) => e.type === "agent-output" && e.event.type === "status").map((e) => (e.type === "agent-output" ? e.event.message : ""));
    expect(status).toContain("Check: 1 value off-token · on-system 0%. Sending it back once with the findings.");
    // Undo puts back what was there before the whole step.
    expect(done.diffs?.[0]?.diff).toContain('+      <h1 data-inspa-edit="a" style={{ color: "var(--color-accent)" }}>Invoices</h1>');
  });

  it("keeps the designer's answer for the retry: a question answered in the first attempt is not asked again (#1201)", async () => {
    const asked: string[] = [];
    const ask = async (q: { text: string }) => {
      asked.push(q.text);
      return "Yes";
    };
    const { agent, events, done, app } = await edit(`make the title red ask: Bold or caps?\n- color: ${hex("4f46e6")}`, { ask });
    // The check sent it back once, and the designer was asked once, not twice.
    expect(agent.tasks).toHaveLength(2);
    expect(agent.tasks[1]!.check).toMatchObject({ attempt: 2 });
    expect(asked).toEqual(["Bold or caps?"]);
    expect(agent.tasks[0]!.answers).toBeUndefined();
    expect(agent.tasks[1]!.answers).toEqual([{ question: "Bold or caps?", answer: "Yes" }]);
    const status = events.filter((e) => e.type === "agent-output" && e.event.type === "status").map((e) => (e.type === "agent-output" ? e.event.message : ""));
    expect(status.filter((m) => m.startsWith("FakeAgent: the designer answered"))).toEqual(['FakeAgent: the designer answered "Yes"']);
    expect(status).toContain('FakeAgent: already answered "Yes", not asking again');
    // And the step still lands on-system, as one step.
    expect(app).toContain('color: "var(--color-accent)"');
    expect(StepCheckSchema.parse(done.check)).toMatchObject({ retried: true, marked: false });
  });

  it("sends back a Tailwind arbitrary value (p-[8px]) once with the token to use, and lands it on-system", async () => {
    const { agent, done, app } = await edit("pad the title", {}, new ArbitraryAgent());
    expect(agent.tasks).toHaveLength(2);
    expect(agent.tasks[1]!.check).toMatchObject({
      attempt: 2,
      findings: [{ kind: "off-token", value: "8px", suggestion: "--space-2", blocking: true, file: "src/App.tsx", line: 6 }],
    });
    expect(agent.tasks[1]!.prompt).toContain("1. src/App.tsx line 6: 8px is not a token; use var(--space-2)");
    expect(app).toContain('<h1 className="p-[var(--space-2)]">');
    expect(done.findings).toEqual([]);
    expect(StepCheckSchema.parse(done.check)).toMatchObject({
      retried: true,
      marked: false,
      first: { passed: false, score: { tokens: 0, raw: 1, share: 0 } },
      result: { attempt: 2, passed: true, score: { tokens: 1, raw: 0, share: 1 } },
    });
  });

  it("lands the second result marked when it still fails, and never retries twice", async () => {
    const { agent, done, app } = await edit(`make the title red ${FAKE_STUBBORN_HINT}\n- color: ${hex("4f46e6")}`);
    expect(agent.tasks).toHaveLength(2);
    expect(app).toContain(`color: "${hex("4f46e6")}"`);
    const check = StepCheckSchema.parse(done.check);
    expect(check).toMatchObject({ retried: true, marked: true, result: { attempt: 2, passed: false, score: { raw: 1, share: 0 } } });
    expect(done.findings).toHaveLength(1);
    expect(done.summary).toContain("Check: 1 value off-token · on-system 0%. Landed marked: needs a look.");
  });

  it("lands the first result marked when the retry fails, without failing the step", async () => {
    const agent = new FailingRetryAgent("throw");
    const { events, done, app } = await edit(`make the title red\n- color: ${hex("4f46e6")}`, {}, agent);
    expect(agent.tasks).toHaveLength(2);
    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(app).toContain(`color: "${hex("4f46e6")}"`);
    expect(StepCheckSchema.parse(done.check)).toMatchObject({ retried: true, marked: true, result: { attempt: 2, passed: false } });
    expect(done.summary).toContain("The retry after the check failed (the model went away); the first result lands.");
  });

  it("puts back what a retry wrote before it failed, so the first result is what lands", async () => {
    const agent = new FailingRetryAgent("write-then-throw");
    const { events, done, app } = await edit(`make the title red\n- color: ${hex("4f46e6")}`, {}, agent);
    expect(agent.tasks).toHaveLength(2);
    // The retry did write its fix before it threw.
    expect(events.some((e) => e.type === "agent-output" && e.event.type === "file-changed" && e.event.file === "src/App.tsx")).toBe(true);
    expect(events.some((e) => e.type === "error")).toBe(false);
    expect(app).toContain(`color: "${hex("4f46e6")}"`);
    expect(app).not.toContain("var(--color-accent)");
    expect(done.files).toEqual(["src/App.tsx"]);
    // The final look is of the first result, and says so.
    expect(StepCheckSchema.parse(done.check)).toMatchObject({ retried: true, marked: true, result: { attempt: 2, passed: false } });
    expect(done.summary).toContain("The retry after the check failed (the model went away); what it wrote was put back and the first result lands.");
  });

  it("lands the first result marked when the retry takes the whole change out", async () => {
    const { agent, done, app } = await edit(`make the title red\n- color: ${hex("4f46e6")}`, {}, new UndoingAgent());
    expect(agent.tasks).toHaveLength(2);
    expect(app).toContain(hex("4f46e6"));
    expect(done.files).toEqual(["src/App.tsx"]);
    expect(done.check).toMatchObject({ retried: true, marked: true });
    expect(done.summary).toContain("The retry after the check took the change out again; the first result lands.");
    expect(done.summary).not.toContain("Now uses the token.");
  });

  it("lands the first result marked when the landing guard refuses the retry", async () => {
    const agent = new FailingRetryAgent("saved-under");
    const { events, done, app } = await edit(`make the title red\n- color: ${hex("4f46e6")}`, {}, agent);
    expect(agent.tasks).toHaveLength(2);
    expect(events.some((e) => e.type === "error")).toBe(false);
    // The retry's write is put back; the other person's save stays.
    expect(app).toContain(`color: "${hex("4f46e6")}"`);
    expect(app).not.toContain("var(--color-accent)");
    expect(app).toContain("// saved by someone else");
    expect(app).not.toContain("stray line");
    expect(StepCheckSchema.parse(done.check)).toMatchObject({ retried: true, marked: true, result: { attempt: 2, passed: false } });
    expect(done.summary).toContain("The retry after the check was put back:");
  });

  it("stops the step when it is cancelled during the retry", async () => {
    const agent = new FailingRetryAgent("hang");
    const job = runEdit({ root: dir, selection, prompt: `red\n- color: ${hex("4f46e6")}`, agent, checkPass: true, cancelGraceMs: 10 });
    const seen: EditEvent[] = [];
    for await (const e of job) {
      seen.push(e);
      if (e.type === "agent-output" && e.event.type === "status" && e.event.message.startsWith("Check:")) job.cancel("enough");
    }
    expect(agent.tasks).toHaveLength(2);
    expect(await job.result).toMatchObject({ type: "error", reason: "cancelled" });
  });

  it("lands an on-system step after one look, with no retry", async () => {
    const { agent, done } = await edit("tighter\n- padding: var(--space-2)");
    expect(agent.tasks).toHaveLength(1);
    expect(done.check).toMatchObject({ retried: false, marked: false, result: { attempt: 1, passed: true, score: { tokens: 1, raw: 0, share: 1 } } });
    expect(done.summary).not.toContain("Check:");
  });

  it("with retry off, looks and scores but never sends the agent back", async () => {
    const { agent, done } = await edit(`red\n- color: ${hex("4f46e6")}`, { checkPass: { retry: false } });
    expect(agent.tasks).toHaveLength(1);
    expect(done.check).toMatchObject({ retried: false, marked: true, result: { attempt: 1, passed: false } });
  });

  // #885: a render is 0.4-1.2 s on the edit's critical path, so a look is rendered only when it can change something.
  describe("renders the frames only when the look can change the outcome", () => {
    const counting = () => {
      const attempts: number[] = [];
      const render: CheckRenderer = {
        render: async (input) => {
          attempts.push(input.attempt);
          return { shots: [{ frame: "Page", size: "1280×800", path: `.inspa/check/${input.attempt}.png` }], findings: [] };
        },
      };
      return { attempts, render };
    };

    it("renders a step that passes its first look and lands as it was once, not twice", async () => {
      const { attempts, render } = counting();
      const { agent, done } = await edit("tighter\n- padding: var(--space-2)", { checkPass: { render } });
      expect(agent.tasks).toHaveLength(1);
      expect(attempts).toEqual([1]);
      expect(done.check).toMatchObject({ retried: false, result: { attempt: 1, passed: true, rendered: true, shots: [{ path: ".inspa/check/1.png" }] } });
    });

    it("renders the retry when its diff passes: the page decides whether it lands marked", async () => {
      const { attempts, render } = counting();
      const { done } = await edit(`make the title red\n- color: ${hex("4f46e6")}`, { checkPass: { render } });
      expect(attempts).toEqual([1, 2]);
      expect(done.check).toMatchObject({ retried: true, marked: false, result: { attempt: 2, passed: true, rendered: true } });
    });

    it("does not render a retry whose diff still blocks: it lands marked either way, with the first look's shots", async () => {
      const { attempts, render } = counting();
      const { done } = await edit(`make the title red ${FAKE_STUBBORN_HINT}\n- color: ${hex("4f46e6")}`, { checkPass: { render } });
      expect(attempts).toEqual([1]);
      expect(done.check).toMatchObject({
        retried: true,
        marked: true,
        first: { attempt: 1, rendered: true, shots: [{ path: ".inspa/check/1.png" }] },
        result: { attempt: 2, passed: false, rendered: false },
      });
    });
  });

  describe("in a Tailwind project (RN-12: theme classes are tokens)", () => {
    /** Writes the token colour, then adds Tailwind theme classes to the same <h1>. */
    class ClassesAgent extends CountingAgent {
      override async run(task: EditTask, opts: RunOptions): Promise<EditResult> {
        const result = await super.run(task, opts);
        const app = join(dir, "src/App.tsx");
        opts.beforeWrite?.(app);
        await writeFile(app, (await readFile(app, "utf8")).replace("<h1 ", '<h1 className="p-4 md:text-sm flex" '), "utf8");
        opts.afterWrite?.(app);
        return result;
      }
    }
    const prompt = "make the title the accent\n- color: var(--color-accent)";

    it("counts the step's theme classes in the score on the run's check", async () => {
      await writeFile(join(dir, "src/app.css"), '@import "tailwindcss";\n', "utf8");
      git("add", ".");
      git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "tailwind");
      const { agent, done, app } = await edit(prompt, {}, new ClassesAgent());
      expect(app).toContain('className="p-4 md:text-sm flex"');
      expect(agent.tasks).toHaveLength(1);
      expect(StepCheckSchema.parse(done.check)).toMatchObject({
        retried: false,
        result: { passed: true, score: { tokens: 3, components: 0, raw: 0, share: 1 } },
      });
    });

    it("counts a v3 config's theme.extend classes (bg-brand, p-gutter) as tokens", async () => {
      class BrandAgent extends CountingAgent {
        override async run(task: EditTask, opts: RunOptions): Promise<EditResult> {
          const result = await super.run(task, opts);
          const app = join(dir, "src/App.tsx");
          opts.beforeWrite?.(app);
          await writeFile(app, (await readFile(app, "utf8")).replace("<h1 ", '<h1 className="bg-brand p-gutter rounded-md flex" '), "utf8");
          opts.afterWrite?.(app);
          return result;
        }
      }
      await writeFile(
        join(dir, "tailwind.config.js"),
        `module.exports = { content: ["./src/**/*.tsx"], theme: { extend: { colors: { brand: "${hex("ff3366")}" }, spacing: { gutter: "20px" } } } };\n`,
        "utf8",
      );
      git("add", ".");
      git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "tailwind v3");
      const { agent, done, app } = await edit(prompt, {}, new BrandAgent());
      expect(app).toContain('className="bg-brand p-gutter rounded-md flex"');
      expect(agent.tasks).toHaveLength(1);
      // var(--color-accent), bg-brand, p-gutter and rounded-md: before the config was read, bg-brand and p-gutter counted neither way.
      expect(StepCheckSchema.parse(done.check)).toMatchObject({
        retried: false,
        result: { passed: true, score: { tokens: 4, components: 0, raw: 0, share: 1 } },
      });
    });

    it("does not count class names in a project without Tailwind", async () => {
      const { done } = await edit(prompt, {}, new ClassesAgent());
      expect(StepCheckSchema.parse(done.check).result.score).toEqual({ tokens: 1, components: 0, raw: 0, share: 1 });
    });
  });

  // #1367: a multi-select across files runs one call per file; the check pass looks at their work as one step and sends
  // back, once and at the same time, each call whose file holds a blocking finding, with only its own findings.
  describe("a multi-select across files (parallel calls)", () => {
    const both = { ...selection, also: [{ src: "src/Button.tsx:2:10", component: "Button" }] };
    const red = `make these red\n- color: ${hex("4f46e6")}`;
    const button = () => readFile(join(dir, "src/Button.tsx"), "utf8");

    it("sends each call back once with its own file's findings, at the same time, and lands the step on-system", async () => {
      const { agent, events, done, app } = await edit(red, { selection: both });
      expect(agent.tasks).toHaveLength(4);
      const firsts = agent.tasks.slice(0, 2);
      const retries = agent.tasks.slice(2);
      expect(firsts.every((t) => t.check === undefined && t.part)).toBe(true);
      expect(retries.map((t) => t.part?.index).sort()).toEqual([0, 1]);
      for (const t of retries) {
        const file = t.part!.index === 0 ? "src/App.tsx" : "src/Button.tsx";
        const other = file === "src/App.tsx" ? "src/Button.tsx" : "src/App.tsx";
        expect(t.check).toMatchObject({ attempt: 2 });
        expect(t.check!.findings.length).toBeGreaterThan(0);
        expect(t.check!.findings.every((f) => f.file === file)).toBe(true);
        expect(t.prompt).toContain(`1. ${file} line`);
        expect(t.prompt).not.toContain(`${other} line`);
      }
      expect(app).not.toContain(hex("4f46e6"));
      expect(await button()).not.toContain(hex("4f46e6"));
      expect(done.files).toEqual(["src/App.tsx", "src/Button.tsx"]);
      expect(done.groups?.every((g) => g.ok)).toBe(true);
      expect(done.findings).toEqual([]);
      expect(StepCheckSchema.parse(done.check)).toMatchObject({
        retried: true,
        marked: false,
        first: { attempt: 1, passed: false, score: { raw: 2, share: 0 } },
        result: { attempt: 2, passed: true, score: { tokens: 2, raw: 0, share: 1 } },
      });
      expect(done.summary).toContain("After the check:");
      const status = events
        .filter((e) => e.type === "agent-output" && e.event.type === "status")
        .map((e) => (e.type === "agent-output" ? e.event.message : ""));
      expect(status).toContain("Check: 2 values off-token · on-system 0%. Sending src/App.tsx, src/Button.tsx back once with the findings.");
      // The retries report per call, as the first calls do.
      const retryGroups = events.filter((e) => e.type === "group" && e.state === "running");
      expect(retryGroups).toHaveLength(4);
    });

    it("sends back only the call whose file has the finding", async () => {
      /** The App call writes a token, the Button call a raw hex (its retry, the token). */
      class SplitAgent extends CountingAgent {
        override run(task: EditTask, opts: RunOptions): Promise<EditResult> {
          const raw = task.part?.index === 1 && !task.check;
          return super.run({ ...task, prompt: raw ? task.prompt : task.prompt.replace(hex("4f46e6"), "var(--color-accent)") }, opts);
        }
      }
      const { agent, done } = await edit(red, { selection: both }, new SplitAgent());
      expect(agent.tasks).toHaveLength(3);
      expect(agent.tasks[2]!.part?.index).toBe(1);
      expect(agent.tasks[2]!.check!.findings.map((f) => f.file)).toEqual(["src/Button.tsx"]);
      expect(await button()).not.toContain(hex("4f46e6"));
      expect(StepCheckSchema.parse(done.check)).toMatchObject({ retried: true, marked: false, result: { attempt: 2, passed: true } });
    });

    it("lands the second result marked when it still fails, and never sends a call back twice", async () => {
      const { agent, done, app } = await edit(`make these red ${FAKE_STUBBORN_HINT}\n- color: ${hex("4f46e6")}`, { selection: both });
      expect(agent.tasks).toHaveLength(4);
      expect(app).toContain(hex("4f46e6"));
      expect(StepCheckSchema.parse(done.check)).toMatchObject({ retried: true, marked: true, result: { attempt: 2, passed: false } });
      expect(done.summary).toContain("Landed marked: needs a look.");
    });

    it("puts back a call's retry that fails: that call's first result lands, the other's retry stays", async () => {
      /** The Button call's retry goes away after writing its fix. */
      class OneFails extends CountingAgent {
        override async run(task: EditTask, opts: RunOptions): Promise<EditResult> {
          const result = await super.run(task, opts);
          if (task.check && task.part?.index === 1) throw new Error("the model went away");
          return result;
        }
      }
      const { events, done, app } = await edit(red, { selection: both }, new OneFails());
      expect(events.some((e) => e.type === "error")).toBe(false);
      expect(app).not.toContain(hex("4f46e6"));
      expect(await button()).toContain(hex("4f46e6"));
      expect(done.files).toEqual(["src/App.tsx", "src/Button.tsx"]);
      expect(done.summary).toContain("The retry of src/Button.tsx after the check failed (the model went away); its first result lands.");
      expect(StepCheckSchema.parse(done.check)).toMatchObject({ retried: true, marked: true, result: { attempt: 2, passed: false, score: { raw: 1 } } });
    });

    it("lands each call's first result marked when its retry takes the change out", async () => {
      const { done, app } = await edit(red, { selection: both }, new UndoingAgent());
      expect(app).toContain(hex("4f46e6"));
      expect(done.files).toHaveLength(2);
      expect(done.check).toMatchObject({ retried: true, marked: true });
      expect(done.summary).toContain("took the change out again; its first result lands.");
    });

    it("with retry off, looks at the calls but never sends them back", async () => {
      const { agent, done } = await edit(red, { selection: both, checkPass: { retry: false } });
      expect(agent.tasks).toHaveLength(2);
      expect(done.check).toMatchObject({ retried: false, marked: true });
    });
  });

  it("is off unless asked for", async () => {
    const { agent, done } = await edit(`red\n- color: ${hex("4f46e6")}`, { checkPass: undefined });
    expect(agent.tasks).toHaveLength(1);
    expect(done.check).toBeUndefined();
  });

  it("puts both looks and the score into the run events, and the card keeps the one the step landed with", async () => {
    const { events } = await edit(`make the title red\n- color: ${hex("4f46e6")}`);
    const toRun = editRunEvents({ person: "Maya" });
    const runEvents = events.flatMap((e, i) => toRun(e, `t${i}`));
    for (const e of runEvents) RunEventSchema.parse(e);
    const checks = runEvents.filter((e) => e.type === "run.check");
    expect(checks.map((e) => e.type === "run.check" && [e.check.attempt, e.check.passed, e.retrying ?? false, e.marked ?? false])).toEqual([
      [1, false, true, false],
      [2, true, false, false],
    ]);
    const types = runEvents.map((e) => e.type);
    expect(types.indexOf("run.check")).toBeLessThan(types.indexOf("run.state"));
    const [card] = runEvents.reduce(applyRunEvent, [] as readonly RunCard[]);
    expect(card).toMatchObject({ state: "landed", check: { attempt: 2, passed: true, blocking: 0 }, score: { tokens: 1, components: 0, raw: 0, share: 1 } });
  });

  describe("when the first write moved the selected element", () => {
    /** Its first write adds a line above the title and paints the title a raw hex; its retry uses the token. */
    class MovingAgent extends CountingAgent {
      override async run(task: EditTask, opts: RunOptions): Promise<EditResult> {
        this.tasks.push(task);
        const app = join(dir, "src/App.tsx");
        const was = await readFile(app, "utf8");
        const text = task.check
          ? was.replace(`color: "${hex("4f46e6")}"`, 'color: "var(--color-accent)"')
          : was.replace("<h1>Invoices</h1>", `<p>Due this week</p>\n      <h1 style={{ color: "${hex("4f46e6")}" }}>Invoices</h1>`);
        opts.beforeWrite?.(app, { text });
        await writeFile(app, text, "utf8");
        opts.afterWrite?.(app);
        opts.onEvent?.({ type: "file-changed", message: "Edited src/App.tsx", file: "src/App.tsx" });
        return { changedFiles: ["src/App.tsx"], summary: task.check ? "Used the token." : "Added a line and painted the title.", announced: true };
      }
    }

    it("finds it again and sends the agent back to where it now is, and lands on-system", async () => {
      const { agent, done, app } = await edit("make the title red", {}, new MovingAgent());
      expect(agent.tasks).toHaveLength(2);
      expect(agent.tasks[0]!.context.target).toMatchObject({ file: "src/App.tsx", line: 6, column: 7 });
      // Line 6 is now the added <p>: the retry is about the title, on line 7.
      expect(agent.tasks[1]!.context.target).toMatchObject({ file: "src/App.tsx", line: 7, column: 7 });
      expect(agent.tasks[1]!.check).toMatchObject({ attempt: 2, findings: [{ kind: "off-token", line: 7, blocking: true }] });
      expect(app).toContain('<h1 style={{ color: "var(--color-accent)" }}>Invoices</h1>');
      expect(StepCheckSchema.parse(done.check)).toMatchObject({ retried: true, marked: false, result: { attempt: 2, passed: true } });
    });

    it("in a multi-select across files, sends the call whose element moved back to where it now is", async () => {
      /** The App call moves its title and paints it a raw hex (as MovingAgent); the Button call writes a token. */
      class MovingPartAgent extends MovingAgent {
        override run(task: EditTask, opts: RunOptions): Promise<EditResult> {
          if (task.part?.index === 0) return super.run(task, opts);
          this.tasks.push(task);
          return FakeAgent.prototype.run.call(this, { ...task, prompt: task.prompt.replace(hex("4f46e6"), "var(--color-accent)") }, opts);
        }
      }
      const both = { ...selection, also: [{ src: "src/Button.tsx:2:10", component: "Button" }] };
      const { agent, done, app } = await edit(`make these red\n- color: ${hex("4f46e6")}`, { selection: both }, new MovingPartAgent());
      expect(agent.tasks).toHaveLength(3);
      const retry = agent.tasks[2]!;
      expect(retry.part?.index).toBe(0);
      expect(retry.context.target).toMatchObject({ file: "src/App.tsx", line: 7, column: 7 });
      expect(app).toContain('<h1 style={{ color: "var(--color-accent)" }}>Invoices</h1>');
      expect(StepCheckSchema.parse(done.check)).toMatchObject({ retried: true, marked: false, result: { attempt: 2, passed: true } });
    });

    const before = `export const A = () => (\n  <main>\n    <h1>Invoices</h1>\n    <p>Due</p>\n  </main>\n);\n`;

    it("finds the element by its source, or by its tag's place when the write changed it too", () => {
      const moved = before.replace("<main>\n", "<main>\n    <span>New</span>\n");
      expect(findMoved(before, moved, "A.tsx", 3, 5)).toEqual({ line: 4, column: 5 });
      const changed = before.replace("    <h1>Invoices</h1>", '    <p>Intro</p>\n    <h1 className="x">Invoices</h1>');
      expect(findMoved(before, changed, "A.tsx", 3, 5)).toEqual({ line: 4, column: 5 });
    });

    it("cannot tell when the write added another element with the same tag and changed this one", () => {
      const twice = before.replace("    <h1>Invoices</h1>", '    <h1>Hello</h1>\n    <h1 className="x">Invoices</h1>');
      expect(findMoved(before, twice, "A.tsx", 3, 5)).toBeUndefined();
      expect(findMoved(before, before, "A.tsx", 1, 1)).toBeUndefined(); // not an element
    });

    it("moves the selection's src, and makes a new token for a src that carried one", () => {
      const now = before.replace("<main>\n", "<main>\n    <span>New</span>\n");
      const target = { file: "A.tsx", line: 3, column: 5 };
      expect(movedSelection(target, { src: "A.tsx:3:5", component: "A" }, before, now)).toEqual({
        target: { file: "A.tsx", line: 4, column: 5 },
        selection: { src: "A.tsx:4:5", component: "A" },
      });
      const token = makeSelectionToken("A.tsx:3:5", before, 3, 5)!;
      expect(token).toBeTruthy();
      const out = movedSelection(target, { src: token }, before, now);
      expect(out.selection.src).toBe(makeSelectionToken("A.tsx:4:5", now, 4, 5));
      expect(out.selection.src).not.toBe(token);
      // Not moved, nothing to read, or can't be told: unchanged.
      const same = { src: "A.tsx:3:5" };
      expect(movedSelection(target, same, before, before.replace("Due", "Late")).selection).toBe(same);
      expect(movedSelection(target, same, undefined, now).selection).toBe(same);
      expect(movedSelection(target, same, before, null).selection).toBe(same);
    });

    it("gives a token-bearing selection a token the strict edit request proves at the new place", async () => {
      const now = before.replace("<main>\n", "<main>\n    <span>New</span>\n");
      await writeFile(join(dir, "A.tsx"), now, "utf8");
      const target = { file: "A.tsx", line: 3, column: 5 };
      const old = makeSelectionToken("A.tsx:3:5", before, 3, 5)!;
      // Its own token, inside the location.
      const own = movedSelection(target, { src: old }, before, now);
      expect(resolveSelection(dir, own.selection).at).toMatchObject({ file: "A.tsx", line: 4, column: 5, proven: true });
      // A token the request carries (how the editor sends it): the old one is stale after the first write.
      const request = newEditRequest(new Map([["A.tsx:3:5", old]]), true);
      editRequests.run(request, () => {
        expect(() => resolveSelection(dir, { src: "A.tsx:3:5" })).toThrow();
        const carried = movedSelection(target, { src: "A.tsx:3:5" }, before, now);
        expect(carried.selection.src).toBe("A.tsx:4:5");
        expect(resolveSelection(dir, carried.selection).at).toMatchObject({ line: 4, column: 5, proven: true });
      });
      // Not moved but carried: the same place gets a token for the new text.
      const edited = before.replace("<p>Due</p>", "<p>Late</p>");
      await writeFile(join(dir, "A.tsx"), edited, "utf8");
      editRequests.run(newEditRequest(new Map([["A.tsx:3:5", old]]), true), () => {
        const kept = movedSelection(target, { src: "A.tsx:3:5" }, before, edited);
        expect(kept.selection.src).toBe("A.tsx:3:5");
        expect(resolveSelection(dir, kept.selection).at).toMatchObject({ line: 3, proven: true });
      });
    });
  });
});
