import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AgentError,
  FakeAgent,
  diffSnapshots,
  isEditRunning,
  minimalContext,
  repoPaths,
  runEdit,
  snapshotTree,
  type AgentAdapter,
  type EditEvent,
  type EditJob,
  type RunOptions,
} from "../index.js";

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));

let dir: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" }).toString();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "inspa-edit-"));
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

const selection = { src: "src/App.tsx:7:7", component: "App" };

/** An agent that waits until aborted (or forever if it ignores the signal). */
class HangingAgent implements AgentAdapter {
  readonly name = "hanging";
  constructor(private readonly respectAbort = true) {}
  run(_task: unknown, opts: RunOptions): Promise<never> {
    opts.onEvent?.({ type: "status", message: "thinking…" });
    return new Promise((_, reject) => {
      if (!this.respectAbort) return;
      opts.signal?.addEventListener("abort", () => {
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
  }
}

describe("runEdit", () => {
  it("runs the fake agent and reports the edited file (happy path)", async () => {
    const job = runEdit({ root: dir, selection, prompt: "make it pop", agent: new FakeAgent() });
    const events = await collect(job);
    expect(events.map((e) => e.type)).toEqual(["started", "context", "agent-output", "agent-output", "agent-output", "files-changed", "done"]);
    const ctx = events.find((e) => e.type === "context");
    // Default context is the project context builder (#7): source + the fixture's tokens.css.
    expect(ctx?.type === "context" && ctx.summary).toBe("<App> src/App.tsx:7 · 2 tokens");
    expect(ctx?.type === "context" && ctx.context.surroundingSource).toContain("<section");
    expect(ctx?.type === "context" && ctx.context.tokens?.map((t) => t.name)).toContain("--space-2");
    const changed = events.find((e) => e.type === "files-changed");
    expect(changed).toMatchObject({ files: ["src/App.tsx"] });
    const done = await job.result;
    expect(done).toMatchObject({ type: "done", files: ["src/App.tsx"], jobId: job.id });
    expect(await readFile(join(dir, "src/App.tsx"), "utf8")).toContain('data-inspa-edit="a"');
    expect(isEditRunning(dir)).toBe(false);
  });

  it("puts the prompt's @ mentions in the agent context and its summary (#424)", async () => {
    const events = await collect(runEdit({ root: dir, selection, prompt: "pad with @space-2 and @nope", agent: new FakeAgent() }));
    const ctx = events.find((e) => e.type === "context");
    expect(ctx?.type === "context" && ctx.summary).toBe("<App> src/App.tsx:7 · 2 tokens · mentions @space-2");
    expect(ctx?.type === "context" && ctx.context.mentions?.tokens.map((t) => t.name)).toEqual(["--space-2"]);
    expect(ctx?.type === "context" && ctx.context.mentions?.components).toEqual([]);
  });

  it("runs the off-system check on the edit and puts the findings on done (#117)", async () => {
    const done = await runEdit({ root: dir, selection, prompt: "make it pop", agent: new FakeAgent() }).result;
    // The fake agent writes `backgroundColor: "var(--inspa-fake-a, #fde68a)"`: not a project token.
    expect(done.type === "done" && done.findings).toEqual([expect.objectContaining({ file: "src/App.tsx", kind: "color", value: "#fde68a" })]);
  });

  it("reports findings: [] for an on-system edit", async () => {
    const onSystem: AgentAdapter = {
      name: "on-system",
      async run(_task, opts) {
        const f = join(opts.cwd, "src/App.tsx");
        opts.beforeWrite?.(f); // it changes the file outside the selected element: an agent that says what it writes (#1592)
        await writeFile(f, (await readFile(f, "utf8")) + 'export const pad = "var(--space-2)";\n');
        return { changedFiles: ["src/App.tsx"], summary: "ok", announced: true };
      },
    };
    const done = await runEdit({ root: dir, selection, prompt: "x", agent: onSystem }).result;
    expect(done).toMatchObject({ type: "done", files: ["src/App.tsx"], findings: [] });
  });

  it("flags a Next Server Component the edit gave a hook (#1174)", async () => {
    await writeFile(join(dir, "next.config.mjs"), "export default {};\n");
    await mkdir(join(dir, "app"), { recursive: true });
    await writeFile(join(dir, "app/page.tsx"), "export default function Page() {\n  return <p>hi</p>;\n}\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "next");
    const addsState: AgentAdapter = {
      name: "adds-state",
      async run(_task, opts) {
        await writeFile(
          join(opts.cwd, "app/page.tsx"),
          'import { useState } from "react";\nexport default function Page() {\n  const [n] = useState(0);\n  return <p>{n}</p>;\n}\n',
        );
        return { summary: "ok" };
      },
    };
    const done = await runEdit({ root: dir, selection, prompt: "x", agent: addsState }).result;
    expect(done).toMatchObject({
      type: "done",
      files: ["app/page.tsx"],
      findings: [{ file: "app/page.tsx", line: 3, kind: "client-boundary", value: "useState" }],
    });
  });

  it("reports only files changed by this job, even when the file was already dirty", async () => {
    await writeFile(join(dir, "src/Button.tsx"), "// unrelated local change\n");
    await writeFile(join(dir, "src/App.tsx"), (await readFile(join(dir, "src/App.tsx"), "utf8")) + "\n");
    const done = await runEdit({ root: dir, selection, prompt: "x", agent: new FakeAgent() }).result;
    expect(done).toMatchObject({ type: "done", files: ["src/App.tsx"] });
  });

  it("uses an injected buildContext", async () => {
    const job = runEdit({
      root: dir,
      selection: { ...selection, props: { variant: "primary" } },
      prompt: "x",
      agent: new FakeAgent(),
      buildContext: ({ target, selection: sel }) => ({
        target,
        props: sel.props,
        tokens: [{ name: "--space-2", value: "8px" }],
      }),
    });
    const events = await collect(job);
    const ctx = events.find((e) => e.type === "context");
    expect(ctx).toMatchObject({ summary: "<App> src/App.tsx:7 · 1 tokens · 1 props" });
  });

  it("can use the lighter minimalContext (no tokens)", async () => {
    const events = await collect(runEdit({ root: dir, selection, prompt: "x", agent: new FakeAgent(), buildContext: minimalContext }));
    const ctx = events.find((e) => e.type === "context");
    expect(ctx).toMatchObject({ summary: "<App> src/App.tsx:7" });
    expect(ctx?.type === "context" && ctx.context.tokens).toBeUndefined();
  });

  it("refuses a second edit on the same root with a busy error", async () => {
    const first = runEdit({ root: dir, selection, prompt: "x", agent: new FakeAgent({ delayMs: 100 }) });
    expect(isEditRunning(dir)).toBe(true);
    const second = runEdit({ root: dir, selection, prompt: "y", agent: new FakeAgent() });
    const events = await collect(second);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "error", reason: "busy" });
    expect(events[0]?.type === "error" && events[0].message).toContain("already running");
    expect((await first.result).type).toBe("done");
    // The root is free again as soon as the first job reports done.
    expect((await runEdit({ root: dir, selection, prompt: "z", agent: new FakeAgent() }).result).type).toBe("done");
  });

  it("times out and cancels the agent", async () => {
    let aborted = false;
    const agent = new HangingAgent();
    const orig = agent.run.bind(agent);
    agent.run = (task, opts) => {
      opts.signal?.addEventListener("abort", () => (aborted = true));
      return orig(task, opts);
    };
    const events = await collect(runEdit({ root: dir, selection, prompt: "x", agent, timeoutMs: 50 }));
    const last = events.at(-1);
    expect(last).toMatchObject({ type: "error", reason: "timeout", files: [] });
    expect(last?.type === "error" && last.message).toMatch(/did not finish within 50ms/);
    expect(aborted).toBe(true);
    expect(events.some((e) => e.type === "agent-output")).toBe(true);
    expect(isEditRunning(dir)).toBe(false);
  });

  it("is cancelled by an AbortSignal", async () => {
    const ac = new AbortController();
    const job = runEdit({ root: dir, selection, prompt: "x", agent: new HangingAgent(), signal: ac.signal });
    setTimeout(() => ac.abort("designer pressed stop"), 20);
    const result = await job.result;
    expect(result).toMatchObject({ type: "error", reason: "cancelled", message: "Cancelled: designer pressed stop" });
  });

  it("takes back what the agent had already changed when it is stopped", async () => {
    const file = join(dir, "src/App.tsx");
    const was = await readFile(file, "utf8");
    let wrote = () => {};
    const written = new Promise<void>((done) => (wrote = done));
    const agent: AgentAdapter = {
      name: "half-way",
      async run(_task, opts) {
        opts.beforeWrite?.(file);
        await writeFile(file, was.replace("<section", '<section data-half="1"'));
        opts.afterWrite?.(file);
        wrote();
        return await new Promise<never>((_, reject) => opts.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      },
    };
    const job = runEdit({ root: dir, selection, prompt: "x", agent });
    await written;
    job.cancel();
    expect(await job.result).toMatchObject({ type: "error", reason: "cancelled" });
    expect(await readFile(file, "utf8")).toBe(was);
  });

  it("is cancelled by job.cancel(), even if the agent ignores the signal", async () => {
    const job = runEdit({ root: dir, selection, prompt: "x", agent: new HangingAgent(false), cancelGraceMs: 10 });
    setTimeout(() => job.cancel(), 20);
    expect(await job.result).toMatchObject({ type: "error", reason: "cancelled" });
    expect(isEditRunning(dir)).toBe(false);
  });

  it("reports an agent that throws, with any files it changed first", async () => {
    const agent: AgentAdapter = {
      name: "broken",
      async run(_task, opts) {
        await writeFile(join(opts.cwd, "src/half-done.tsx"), "export {};\n");
        throw new Error("model overloaded");
      },
    };
    const events = await collect(runEdit({ root: dir, selection, prompt: "x", agent }));
    expect(events.map((e) => e.type)).toEqual(["started", "context", "files-changed", "error"]);
    expect(events.at(-1)).toMatchObject({
      type: "error",
      reason: "agent-failed",
      message: "The broken agent failed: model overloaded",
      files: ["src/half-done.tsx"],
    });
  });

  it("carries a classified agent failure's kind and hint (#1222)", async () => {
    const agent: AgentAdapter = {
      name: "cursor",
      async run() {
        throw new AgentError("Cursor run failed: Not logged in", "auth", "cursor", "Sign in with `cursor-agent login`.");
      },
    };
    expect(await runEdit({ root: dir, selection, prompt: "x", agent }).result).toMatchObject({
      type: "error",
      reason: "agent-failed",
      message: "The cursor agent failed: Cursor run failed: Not logged in",
      agentErrorKind: "auth",
      hint: "Sign in with `cursor-agent login`.",
    });
    const plain = await runEdit({ root: dir, selection, prompt: "x", agent: { name: "x", run: async () => Promise.reject(new Error("boom")) } }).result;
    expect(plain).not.toHaveProperty("agentErrorKind");
    expect(plain).not.toHaveProperty("hint");
  });

  it("rejects bad selections and empty prompts", async () => {
    const bad = await runEdit({ root: dir, selection: { src: "nonsense" }, prompt: "x", agent: new FakeAgent() }).result;
    expect(bad).toMatchObject({ type: "error", reason: "invalid-request" });
    const outside = await runEdit({ root: dir, selection: { src: "../etc/passwd:1:1" }, prompt: "x", agent: new FakeAgent() }).result;
    expect(outside).toMatchObject({ type: "error", reason: "invalid-request" });
    const empty = await runEdit({ root: dir, selection, prompt: "  ", agent: new FakeAgent() }).result;
    expect(empty).toMatchObject({ type: "error", reason: "invalid-request" });
  });

  it("reports a context failure", async () => {
    const res = await runEdit({ root: dir, selection: { src: "src/App.tsx:999:1" }, prompt: "x", agent: new FakeAgent() }).result;
    expect(res).toMatchObject({ type: "error", reason: "context-failed" });
  });

  it("needs a git work tree", async () => {
    const plain = await mkdtemp(join(tmpdir(), "inspa-nogit-"));
    try {
      await cp(FIXTURE, plain, { recursive: true });
      const res = await runEdit({ root: plain, selection, prompt: "x", agent: new FakeAgent() }).result;
      expect(res).toMatchObject({ type: "error", reason: "git-failed" });
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });

  it("writes a new token in the same job, so both files are this edit's changes (#409)", async () => {
    let seen = "";
    const agent: AgentAdapter = {
      name: "spy",
      async run(task, opts) {
        seen = task.prompt;
        return new FakeAgent().run(task, opts);
      },
    };
    const job = runEdit({
      root: dir,
      selection,
      prompt: "color: var(--color-brand-2)",
      agent,
      token: { name: "--color-brand-2", value: "#ff3366", kind: "color" },
    });
    const events = await collect(job);
    const done = await job.result;
    expect(done).toMatchObject({ type: "done" });
    expect(done.type === "done" && [...done.files].sort()).toEqual(["src/App.tsx", "src/tokens.css"]);
    expect(await readFile(join(dir, "src/tokens.css"), "utf8")).toBe(
      ":root {\n  --color-accent: #4f46e5;\n  --color-brand-2: #ff3366;\n  --space-2: 8px;\n}\n",
    );
    // The agent's context already has the token, and the prompt says to use it.
    const ctx = events.find((e) => e.type === "context");
    expect(ctx?.type === "context" && ctx.context.tokens?.map((t) => t.name)).toContain("--color-brand-2");
    expect(seen).toContain("already added the design token `--color-brand-2: #ff3366` to src/tokens.css");
  });

  it("fails before the agent runs when the token can't be made (#409)", async () => {
    let ran = false;
    const agent: AgentAdapter = {
      name: "spy",
      async run() {
        ran = true;
        return { summary: "x" };
      },
    };
    const job = runEdit({ root: dir, selection, prompt: "x", agent, token: { name: "--space-2", value: "9px" } });
    await collect(job);
    expect(await job.result).toMatchObject({ type: "error", reason: "invalid-request", message: expect.stringMatching(/already has --space-2/) });
    expect(ran).toBe(false);
    expect(git("status", "--porcelain")).toBe("");
  });
});

describe("snapshotTree / diffSnapshots", () => {
  it("scopes paths to a subdirectory root", async () => {
    const before = await snapshotTree(join(dir, "src"));
    await writeFile(join(dir, "src/App.tsx"), "changed\n");
    await writeFile(join(dir, "outside.txt"), "not in src\n");
    const after = await snapshotTree(join(dir, "src"));
    expect(diffSnapshots(before, after)).toEqual(["App.tsx"]);
  });
});

describe("repoPaths (#657)", () => {
  it("gives top and prefix from one cached rev-parse, and doesn't cache a failure", async () => {
    const top = git("rev-parse", "--show-toplevel").trim();
    expect(await repoPaths(join(dir, "src"))).toEqual({ top, prefix: "src/" });
    expect(await repoPaths(dir)).toEqual({ top, prefix: "" });

    const plain = await mkdtemp(join(tmpdir(), "inspa-norepo-"));
    try {
      await expect(repoPaths(plain)).rejects.toThrow();
      execFileSync("git", ["init", "-q"], { cwd: plain, stdio: "pipe" });
      expect((await repoPaths(plain)).prefix).toBe("");
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });
});
