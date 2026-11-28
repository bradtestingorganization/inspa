// The open-project pipeline (#1484) with a fake for every step: the order, what is skipped, what is asked again,
// what a failed or cancelled step leaves, and that a step nobody listed here is taken as it comes.
import { describe, expect, it, vi } from "vitest";
import type { LauncherApi } from "./api.js";
import { openProject, stepCount, type OpenProgress, type OpenResult, type StepReport } from "./open-project.js";
import type { LauncherStep } from "./steps/index.js";

const api = { get: vi.fn(), post: vi.fn(), open: vi.fn() } as unknown as LauncherApi;
const EDITOR = "http://127.0.0.1:4600/";

/** A project on a fake disk, and the steps of the ticket as fakes that read and change it. */
function world(disk: { git?: boolean; installed?: boolean; env?: boolean; signedIn?: boolean; running?: boolean }) {
  const d = { git: true, installed: false, env: false, signedIn: true, running: false, ...disk };
  const log: string[] = [];
  const emitted: OpenProgress[] = [];
  let alive = true;
  /** What the step on screen is waiting for: the test finishes it, or makes it report. */
  let onScreen: { id: string; finish: () => void; report: (s: StepReport) => void } | null = null;
  const step = (id: string, order: number, needed: () => boolean, finish: () => void): LauncherStep & { finish: () => void } => ({
    id,
    title: `Title of ${id}`,
    order,
    needed: async () => {
      log.push(`ask ${id}`);
      return needed();
    },
    Component: () => null,
    finish,
  });
  const steps = [
    step("git", 5, () => !d.git, () => (d.git = true)),
    step("install", 10, () => !d.installed, () => (d.installed = true)),
    step("env", 20, () => !d.env, () => (d.env = true)),
    step("devserver", 90, () => !d.running, () => (d.running = true)),
  ];
  const open = vi.fn(async () => ({ editorUrl: EDITOR }));
  const run = (all: LauncherStep[] = steps): Promise<OpenResult> =>
    openProject("/work/shop", {
      steps: all,
      api,
      live: () => alive,
      emit: (p) => void emitted.push(p),
      open,
      show: (s, report) =>
        new Promise<void>((done) => {
          log.push(`show ${s.id}`);
          onScreen = {
            id: s.id,
            report,
            finish: () => {
              (s as LauncherStep & { finish?: () => void }).finish?.();
              log.push(`done ${s.id}`);
              done();
            },
          };
        }),
    });
  const screen = async (id: string) => {
    await vi.waitFor(() => expect(onScreen?.id).toBe(id));
    return onScreen!;
  };
  return { d, log, emitted, steps, open, run, screen, step, cancel: () => (alive = false), last: () => emitted.at(-1)! };
}
const states = (p: OpenProgress) => p.items.map((i) => `${i.id}:${i.state}`);

describe("openProject (#1484)", () => {
  it("a fresh project: every needed step in order, one at a time, then the editor", async () => {
    const w = world({});
    const result = w.run();
    const install = await w.screen("install");
    // The plan: what the project needs, counted before anything is drawn. git works, so it is not listed.
    expect(states(w.last())).toEqual(["install:running", "env:pending", "devserver:pending"]);
    expect(w.last()).toMatchObject({ phase: "step", current: "install" });
    expect(stepCount(w.last())).toBe("Step 1 of 3");
    expect(w.open).not.toHaveBeenCalled();
    install.finish();
    (await w.screen("env")).finish();
    expect(stepCount(w.last())).toBe("Step 2 of 3");
    (await w.screen("devserver")).finish();
    expect(await result).toEqual({ kind: "opened", editorUrl: EDITOR });
    expect(w.log.filter((l) => /^(show|done)/.test(l))).toEqual(["show install", "done install", "show env", "done env", "show devserver", "done devserver"]);
    expect(states(w.last())).toEqual(["install:done", "env:done", "devserver:done"]);
    expect(w.last().phase).toBe("opening");
    expect(w.open).toHaveBeenCalledTimes(1);
  });

  it("a project that is already set up opens with no step drawn, after one round of questions", async () => {
    const w = world({ installed: true, env: true, running: true });
    expect(await w.run()).toEqual({ kind: "opened", editorUrl: EDITOR });
    expect(w.log).toEqual(["ask git", "ask install", "ask env", "ask devserver"]);
    expect(w.emitted.map((p) => p.phase)).toEqual(["checking", "opening"]);
    expect(w.emitted.every((p) => p.items.length === 0)).toBe(true);
  });

  it("asks a later step again only after the step before it has finished changing the disk", async () => {
    const w = world({ env: true });
    // The install also writes what the dev server step looks at: asked before the install ends it is needed, after it is not.
    w.steps[1]!.finish = () => {
      w.d.installed = true;
      w.d.running = true;
    };
    const result = w.run();
    const install = await w.screen("install");
    expect(states(w.last())).toEqual(["install:running", "devserver:pending"]);
    const before = w.log.length;
    await new Promise((r) => setTimeout(r, 10));
    expect(w.log.length).toBe(before); // nothing is asked while a step runs
    install.finish();
    expect(await result).toMatchObject({ kind: "opened" });
    expect(w.log.slice(before)).toEqual(["done install", "ask env", "ask devserver"]);
    // Listed by the plan, not needed any more: ticked off, never drawn.
    expect(states(w.last())).toEqual(["install:done", "devserver:done"]);
  });

  it("adds a step that is needed only once an earlier one has run", async () => {
    const w = world({ env: true, running: true });
    w.steps[1]!.finish = () => {
      w.d.installed = true;
      w.d.env = false; // the install brought an example file with a new key
    };
    const result = w.run();
    (await w.screen("install")).finish();
    const env = await w.screen("env");
    expect(states(w.last())).toEqual(["install:done", "env:running"]);
    expect(stepCount(w.last())).toBe("Step 2 of 2");
    env.finish();
    expect(await result).toMatchObject({ kind: "opened" });
  });

  it("a step that fails or waits for the person keeps the pipeline on it; finished steps are not run again", async () => {
    const w = world({});
    const result = w.run();
    (await w.screen("install")).finish();
    const env = await w.screen("env");
    env.report("needs-you");
    expect(states(w.last())).toEqual(["install:done", "env:needs-you", "devserver:pending"]);
    env.finish();
    const dev = await w.screen("devserver");
    dev.report("failed");
    dev.report("failed"); // said twice: emitted once
    expect(states(w.last())).toEqual(["install:done", "env:done", "devserver:failed"]);
    expect(w.emitted.filter((p) => states(p).includes("devserver:failed")).length).toBe(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(w.open).not.toHaveBeenCalled(); // never a half-open project
    expect(w.log.filter((l) => l.startsWith("show"))).toEqual(["show install", "show env", "show devserver"]);
    dev.report("running"); // Retry
    expect(states(w.last())).toContain("devserver:running");
    dev.finish();
    expect(await result).toMatchObject({ kind: "opened" });
    expect(w.log.filter((l) => l === "show install").length).toBe(1);
  });

  it("Cancel stops at the step it is on: nothing later is asked, drawn or opened, and nothing more is emitted", async () => {
    const w = world({});
    const result = w.run();
    const install = await w.screen("install");
    const emitted = w.emitted.length;
    const asked = w.log.length;
    w.cancel();
    install.report("failed");
    install.finish(); // the step unmounting, or a late answer
    expect(await result).toEqual({ kind: "cancelled" });
    expect(w.emitted.length).toBe(emitted);
    expect(w.log.slice(asked)).toEqual(["done install"]);
    expect(w.open).not.toHaveBeenCalled();
  });

  it("a folder that will not open says why; a step whose question throws is skipped", async () => {
    const w = world({ installed: true, env: true, running: true });
    w.steps[2]!.needed = () => Promise.reject(new Error("no such folder"));
    w.open.mockRejectedValueOnce(new Error("shop has 2 apps. Choose one: web, admin."));
    expect(await w.run()).toEqual({ kind: "failed", message: "shop has 2 apps. Choose one: web, admin.", afterSteps: false });
    const again = world({ env: true, running: true });
    again.open.mockRejectedValueOnce(new Error("It exited."));
    const result = again.run();
    (await again.screen("install")).finish();
    expect(await result).toEqual({ kind: "failed", message: "It exited.", afterSteps: true });
  });

  it("takes a step it has never heard of (agent sign-in, #1482) in its place in the order", async () => {
    const w = world({ installed: true, env: true, signedIn: false });
    const signIn = w.step("agent-sign-in", 30, () => !w.d.signedIn, () => (w.d.signedIn = true));
    const result = w.run([...w.steps.slice(0, 3), signIn, w.steps[3]!]);
    const first = await w.screen("agent-sign-in");
    expect(states(w.last())).toEqual(["agent-sign-in:running", "devserver:pending"]);
    first.finish();
    (await w.screen("devserver")).finish();
    expect(await result).toMatchObject({ kind: "opened" });
  });

  it("a step without `needed` is always shown", async () => {
    const w = world({ installed: true, env: true, running: true });
    const always: LauncherStep = { id: "always", title: "Always", Component: () => null };
    const result = w.run([...w.steps, always]);
    (await w.screen("always")).finish();
    expect(await result).toMatchObject({ kind: "opened" });
  });

  it("counts only when there is more than one step", () => {
    const item = (id: string) => ({ id, title: id, state: "pending" as const });
    expect(stepCount({ items: [item("a")], current: "a" })).toBeNull();
    expect(stepCount({ items: [item("a"), item("b")], current: null })).toBeNull();
    expect(stepCount({ items: [item("a"), item("b")], current: "b" })).toBe("Step 2 of 2");
  });
});
