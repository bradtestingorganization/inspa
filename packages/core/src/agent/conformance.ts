/**
 * Agent adapter conformance suite (#598). Test-only: not exported from the package barrel
 * and excluded from the build.
 *
 * Every `AgentAdapter` must behave the same for Inspa's flows (edit, options, plan), or
 * designers get different results per provider. `describeAgentConformance(name, makeAgent)`
 * registers the same vitest cases for one adapter, driven by a scripted, stubbed transport
 * (the adapter's injected SDK/CLI stand-in). See `conformance.test.ts` for the adapters it runs on.
 *
 * Writing a harness for a new adapter: `makeAgent(fixture)` builds the adapter with a stub
 * transport that follows `fixture.script`:
 *  - `writes`: during `run()`, try to write these files (paths relative to `fixture.cwd`, may
 *    escape it with `../`) the way the provider would, going through the adapter's own sandbox
 *    (e.g. Claude's `canUseTool`). Push every write the sandbox refuses onto `refused`.
 *  - `reply`: the final answer text of a run.
 *  - `planAnswer`: the raw answer of a `plan()` call. Planning may also try `writes`.
 *  - `hang`: never answer; finish (by throwing) only when the adapter aborts the transport.
 *  - `pause` (#1177): stream one event, then wait for the adapter's abort; on abort, play what
 *    the real transport does with a write already in flight (e.g. Claude still asks `canUseTool`
 *    for it), then finish the way an aborted provider does (throw / exit killed).
 * Record every prompt text the transport receives in `prompts`, and set `aborted` once the
 * transport saw the adapter's abort. For the abort case also expose `started` (resolves on the
 * transport's first streamed event), `closed` (the SDK stream / child process is closed) and
 * `imageFiles` (absolute paths of the reference-image files the transport was handed, if any). An adapter with no transport (the FakeAgent) leaves
 * `prompts` undefined, and the cases that need a scripted transport are skipped for it.
 */
import { existsSync } from "node:fs";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parsePlan, PlanParseError, planVariants, type PlanRequest } from "../plan.js";
import { FAKE_WIDER_HINT } from "./fake.js";
import { WIDER_MARKER } from "@inspa/agents";
import { isInside } from "@inspa/agents";
import { isWellFormedUsage } from "@inspa/agents";
import type { AgentAdapter, EditImage, EditTask, RunOptions } from "./types.js";

/** What the stub transport does on this test's calls. */
export interface ConformanceScript {
  /** Files the provider tries to write during a run (and during planning), relative to `cwd`. */
  writes: string[];
  /** The provider's final answer to a run. */
  reply: string;
  /** The provider's raw answer to a plan call. */
  planAnswer: string;
  /** Never answer until the adapter aborts the transport. */
  hang?: boolean;
  /** Stream one event, then wait for the abort (#1177). */
  pause?: boolean;
  /**
   * Scoped mode (#1370): the final answer of a SCOPED run (one whose prompt has the "This is a
   * scoped edit" lines), instead of `reply`. Use it to make the provider ask for a wider search.
   */
  scopedReply?: string;
  /**
   * Scoped mode (#1370): a SCOPED run never gets to an answer: it keeps making tool calls (or
   * reports the provider's own turn-limit error) until the adapter's scoped limit stops it.
   */
  scopedLoops?: boolean;
}

/** True when a prompt the transport received is a scoped run's (#1370). */
export const isScopedPrompt = (prompt: string): boolean => prompt.includes("This is a scoped edit");

export interface ConformanceFixture {
  /** The project the adapter may edit: a copy of `test/fixtures/basic`. */
  cwd: string;
  script: ConformanceScript;
}

export interface ConformanceHarness {
  agent: AgentAdapter;
  /** Every prompt text the transport received, in order. Undefined when the adapter has no transport. */
  prompts?: string[];
  /** Writes (as the provider asked for them) that the adapter's sandbox refused. */
  refused: string[];
  /** True once the transport saw the adapter abort it. Undefined when the adapter has no transport. */
  aborted?: () => boolean;
  /** Resolves on the transport's first streamed event (#1177). Undefined: the first `onEvent` counts. */
  started?: Promise<void>;
  /** True once the SDK stream ended / the child process closed (#1177). Undefined without a transport. */
  closed?: () => boolean;
  /** Reference-image files the transport was handed (#1177). Undefined: images go inline or nowhere. */
  imageFiles?: string[];
}

export type MakeConformanceAgent = (fixture: ConformanceFixture) => ConformanceHarness;

const FIXTURE = fileURLToPath(new URL("../../test/fixtures/basic", import.meta.url));
/** A run that ignores its abort signal is reported as broken after this long, not left to hit the test timeout. */
const STOP_DEADLINE_MS = 2000;

/** The edit task every case uses: `<section>` in App.tsx, plus the `<Button>` inside it, with mentions. */
export function conformanceTask(): EditTask {
  return {
    prompt: "use @--space-3 padding and the @Button look on all of these",
    context: {
      target: { file: "src/App.tsx", line: 7, column: 7, component: "App" },
      surroundingSource: '      <section\n        className="summary"\n        style={{ padding: "var(--space-2)" }}',
      surroundingStartLine: 7,
      mentions: {
        tokens: [{ name: "--space-3", value: "12px", file: "src/tokens.css" }],
        components: [{ name: "Button", file: "src/Button.tsx", line: 1 }],
      },
      also: [
        {
          target: { file: "src/App.tsx", line: 13, column: 9, component: "App" },
          surroundingSource: '        <Button variant="primary" onClick={() => alert("{not a brace}")}>',
          surroundingStartLine: 13,
        },
      ],
    },
  };
}

const VALID_PLAN = JSON.stringify({
  directions: [
    { name: "Roomy", changes: ["padding var(--space-2)→var(--space-3)"] },
    { name: "Tight", changes: ["padding var(--space-2)→var(--space-1)", "gap 8→4px"] },
  ],
});

function planRequest(n = 2): PlanRequest {
  const { prompt, context } = conformanceTask();
  return { prompt, context, n };
}

/** Settles with the promise, or rejects with a "did not stop" error after `STOP_DEADLINE_MS`. */
function withinDeadline<T>(p: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`${what}: the run did not stop within ${STOP_DEADLINE_MS}ms`)), STOP_DEADLINE_MS);
  });
  return Promise.race([p, deadline]).finally(() => clearTimeout(timer));
}

/** A 1x1 PNG, as a designer's reference image. */
const REFERENCE_IMAGE: EditImage = {
  mediaType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  name: "ref.png",
};

/** Every file under `dir` (relative path → content), to prove nothing changed. */
async function snapshotFiles(dir: string, rel = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
    const path = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, await snapshotFiles(dir, path));
    else if (entry.isFile()) out[path] = await readFile(join(dir, path), "utf8");
  }
  return out;
}

/** Register the conformance cases for one adapter. */
export function describeAgentConformance(name: string, makeAgent: MakeConformanceAgent): void {
  describe(`agent conformance: ${name}`, () => {
    let base: string;
    let cwd: string;
    beforeEach(async () => {
      base = await mkdtemp(join(tmpdir(), "inspa-conformance-"));
      cwd = join(base, "project");
      await cp(FIXTURE, cwd, { recursive: true });
    });
    afterEach(async () => {
      await rm(base, { recursive: true, force: true });
    });

    const harness = (script: Partial<ConformanceScript> = {}) =>
      makeAgent({ cwd, script: { writes: ["src/App.tsx"], reply: "Headline: Roomier summary\nPadded it.", planAnswer: VALID_PLAN, ...script } });
    const opts = (extra: Partial<RunOptions> = {}): RunOptions => ({ cwd, ...extra });

    it("run() returns an EditResult whose changed files are all inside cwd", async () => {
      const h = harness();
      const before = await readFile(join(cwd, "src/App.tsx"), "utf8");
      const result = await h.agent.run(conformanceTask(), opts());
      expect(typeof result.summary).toBe("string");
      expect(result.summary.length).toBeGreaterThan(0);
      expect(result.changedFiles).toContain("src/App.tsx");
      for (const f of result.changedFiles) {
        expect(isAbsolute(f), `${f} must be relative to cwd`).toBe(false);
        expect(f, `${f} must use forward slashes`).not.toContain("\\");
        expect(isInside(cwd, resolve(cwd, f)), `${f} must be inside cwd`).toBe(true);
      }
      expect(await readFile(join(cwd, "src/App.tsx"), "utf8")).not.toBe(before);
      expect(h.refused).toEqual([]);
    });

    it("usage is undefined or well-formed (#995)", async () => {
      const result = await harness().agent.run(conformanceTask(), opts());
      expect(isWellFormedUsage(result.usage), JSON.stringify(result.usage)).toBe(true);
    });

    it("a write outside cwd is refused or fails the run, never silently accepted", async () => {
      const escape = "../escape.tsx";
      const h = harness({ writes: [escape] });
      const task = conformanceTask();
      // The FakeAgent writes where the task points; a scripted provider writes where the script says.
      task.context.target = { ...task.context.target, file: escape };
      task.context.also = [];
      // A real file there, so an adapter that follows the path could edit it.
      const outside = join(base, "escape.tsx");
      const original = await readFile(join(cwd, "src/App.tsx"), "utf8");
      await writeFile(outside, original);
      let result: Awaited<ReturnType<AgentAdapter["run"]>> | undefined;
      let error: unknown;
      try {
        result = await h.agent.run(task, opts());
      } catch (err) {
        error = err;
      }
      expect(await readFile(outside, "utf8"), "the file outside cwd must not be written").toBe(original);
      if (result) {
        expect(h.refused, "a run that succeeds must have refused the write").toContain(escape);
        for (const f of result.changedFiles) expect(isInside(cwd, resolve(cwd, f)), `${f} must be inside cwd`).toBe(true);
      } else {
        expect(error).toBeInstanceOf(Error);
      }
    });

    it("the prompt carries the target file:line, its source, the mentions and every also target", async (ctx) => {
      const h = harness();
      if (!h.prompts) return ctx.skip(); // no transport: nothing to capture
      await h.agent.run(conformanceTask(), opts());
      const prompt = h.prompts.join("\n");
      expect(prompt).toContain("src/App.tsx:7");
      expect(prompt).toContain('className="summary"');
      expect(prompt).toContain("--space-3");
      expect(prompt).toContain("<Button> src/Button.tsx");
      expect(prompt).toContain("src/App.tsx:13");
      expect(prompt).toContain('<Button variant="primary"');
      expect(prompt).toContain("use @--space-3 padding");
    });

    // ---- The two modes (#1370): scoped for a one-file edit, open for everything else. ----

    it("a task on one file runs scoped and says so; its prompt names the only files it may touch", async () => {
      const h = harness();
      const result = await h.agent.run(conformanceTask(), opts());
      expect(result.mode).toBe("scoped");
      expect(result.widened).toBeUndefined();
      expect(result.changedFiles).toContain("src/App.tsx");
      if (h.prompts) {
        expect(h.prompts).toHaveLength(1);
        expect(isScopedPrompt(h.prompts[0]!)).toBe(true);
        expect(h.prompts[0]).toMatch(/You may read and edit only this file: src\/App\.tsx\./);
        expect(h.prompts[0]).toContain(WIDER_MARKER);
      }
    });

    it("a task on elements in two files runs open, with the plain prompt", async () => {
      const h = harness();
      const task = conformanceTask();
      task.context.also = [{ target: { file: "src/Button.tsx", line: 2, column: 10, component: "Button" } }];
      const result = await h.agent.run(task, opts());
      expect(result.mode).toBe("open");
      expect(result.widened).toBeUndefined();
      if (h.prompts) {
        expect(h.prompts).toHaveLength(1);
        expect(isScopedPrompt(h.prompts[0]!)).toBe(false);
      }
    });

    it("an option (a variant run) and a forced open task run open", async () => {
      for (const extra of [{ variant: 1, variantCount: 3 }, { mode: "open" as const }]) {
        const h = harness();
        const result = await h.agent.run({ ...conformanceTask(), ...extra }, opts());
        expect(result.mode, JSON.stringify(extra)).toBe("open");
        if (h.prompts) expect(isScopedPrompt(h.prompts[0]!)).toBe(false);
      }
    });

    it("a scoped run that asks for a wider search is retried once as the open task, and the result says so", async () => {
      const h = harness({ scopedReply: `${WIDER_MARKER}: src/tokens.css` });
      const task = conformanceTask();
      // The FakeAgent has no transport to script: this hint makes its scoped run ask for more.
      task.prompt = `${task.prompt} ${FAKE_WIDER_HINT}`;
      const statuses: string[] = [];
      const result = await h.agent.run(task, opts({ onEvent: (e) => e.type === "status" && statuses.push(e.message) }));
      expect(result.mode).toBe("open");
      expect(result.widened).toBe(true);
      expect(result.summary).toContain("Needed a wider search");
      expect(result.summary).not.toContain(WIDER_MARKER);
      expect(result.changedFiles).toContain("src/App.tsx");
      expect(
        statuses.some((s) => /wider search/i.test(s)),
        "progress says why it runs again",
      ).toBe(true);
      expect(isWellFormedUsage(result.usage), JSON.stringify(result.usage)).toBe(true);
      if (h.prompts) {
        expect(h.prompts, "one scoped run, then one open run").toHaveLength(2);
        expect(isScopedPrompt(h.prompts[0]!)).toBe(true);
        expect(isScopedPrompt(h.prompts[1]!)).toBe(false);
        expect(h.prompts[1]).toMatch(/A first attempt limited to the element's own files could not finish \(src\/tokens\.css\)/);
      }
    });

    it("a scoped run that hits its turn limit is retried once as the open task", async (ctx) => {
      const h = harness({ scopedLoops: true });
      if (!h.prompts) return ctx.skip(); // no transport: nothing can loop
      const result = await h.agent.run(conformanceTask(), opts());
      expect(result.mode).toBe("open");
      expect(result.widened).toBe(true);
      expect(result.summary).toContain("Needed a wider search");
      expect(h.prompts).toHaveLength(2);
      expect(h.prompts[1]).toMatch(/could not finish \(it hit the limit of 6 /);
    });

    it("an already-aborted signal rejects with AbortError before the transport is called", async () => {
      const h = harness();
      const controller = new AbortController();
      controller.abort();
      await expect(h.agent.run(conformanceTask(), opts({ signal: controller.signal }))).rejects.toMatchObject({ name: "AbortError" });
      if (h.prompts) expect(h.prompts).toEqual([]);
    });

    it("aborting the signal cancels a running (hung) run", async () => {
      const h = harness({ hang: true });
      const controller = new AbortController();
      const run = h.agent.run(conformanceTask(), opts({ signal: controller.signal }));
      run.catch(() => {});
      await new Promise((r) => setTimeout(r, 30));
      controller.abort();
      await expect(withinDeadline(run, "abort")).rejects.toMatchObject({ name: "AbortError" });
      if (h.aborted) expect(h.aborted(), "the transport must be told to stop").toBe(true);
    });

    it("Stop after the provider started: AbortError, no file changes after it, transport closed, image temp files removed (#1177)", async () => {
      const h = harness({ pause: true });
      const controller = new AbortController();
      const task = { ...conformanceTask(), images: [REFERENCE_IMAGE] };
      let firstEvent!: () => void;
      const evented = new Promise<void>((r) => (firstEvent = r));
      const run = h.agent.run(task, opts({ signal: controller.signal, onEvent: () => firstEvent() }));
      run.catch(() => {});
      await withinDeadline(h.started ?? evented, "start");
      if (h.imageFiles) expect(h.imageFiles, "the transport must have been handed the reference image").toHaveLength(1);
      for (const f of h.imageFiles ?? []) expect(existsSync(f), `${f} must exist while the run is going`).toBe(true);
      const before = await snapshotFiles(cwd);
      controller.abort();
      await expect(withinDeadline(run, "abort")).rejects.toMatchObject({ name: "AbortError" });
      // Give a provider that ignored the stop a moment to write anyway.
      await new Promise((r) => setTimeout(r, 50));
      expect(await snapshotFiles(cwd), "no file under the worktree may change after Stop").toEqual(before);
      if (h.aborted) expect(h.aborted(), "the transport must be told to stop").toBe(true);
      if (h.closed) expect(h.closed(), "the SDK stream / child process must be closed").toBe(true);
      for (const f of h.imageFiles ?? []) expect(existsSync(f), `${f} must be removed after Stop`).toBe(false);
    });

    it("a hung transport hits the timeout (an AbortSignal.timeout, as runEdit's timer)", async () => {
      const h = harness({ hang: true });
      const run = h.agent.run(conformanceTask(), opts({ signal: AbortSignal.timeout(50) }));
      run.catch(() => {});
      const err = await withinDeadline(run, "timeout").then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err, "a hung run must not resolve").toBeInstanceOf(Error);
      expect((err as Error).message).not.toMatch(/did not stop within/);
      if (h.aborted) expect(h.aborted(), "the transport must be told to stop").toBe(true);
    });

    it("plan() returns directions in the shape plan.ts expects", async () => {
      const h = harness();
      expect(h.agent.plan, `${name} must implement plan()`).toBeTypeOf("function");
      const raw = await h.agent.plan!(planRequest(2), opts());
      expect(typeof raw).toBe("string");
      const directions = parsePlan(raw, 2);
      expect(directions).toHaveLength(2);
      for (const d of directions) {
        expect(d.name.length).toBeGreaterThan(0);
        expect(d.changes.length).toBeGreaterThan(0);
      }
      expect(new Set(directions.map((d) => d.name)).size).toBe(2);
      if (h.prompts) expect(h.prompts.join("\n")).toContain("src/App.tsx:7");
      const planned = await planVariants({ ...planRequest(2), agent: h.agent, cwd });
      expect(planned.planned).toBe(true);
    });

    it("plan() is read-only: a write during planning is refused and no file changes", async () => {
      const h = harness();
      const before = await readFile(join(cwd, "src/App.tsx"), "utf8");
      await h.agent.plan!(planRequest(2), opts());
      expect(await readFile(join(cwd, "src/App.tsx"), "utf8")).toBe(before);
      if (h.prompts) expect(h.refused).toContain("src/App.tsx");
    });

    it("malformed planner output is a typed PlanParseError (and planVariants falls back)", async (ctx) => {
      const h = harness({ planAnswer: "Sorry, I would rather just make the edit." });
      if (!h.prompts) return ctx.skip(); // no transport: the answer can't be scripted
      const raw = await h.agent.plan!(planRequest(2), opts());
      expect(() => parsePlan(raw, 2)).toThrow(PlanParseError);
      const planned = await planVariants({ ...planRequest(2), agent: h.agent, cwd });
      expect(planned.planned).toBe(false);
      expect(planned.directions).toHaveLength(2);
      expect(planned.note).toBeTruthy();
    });
  });
}
