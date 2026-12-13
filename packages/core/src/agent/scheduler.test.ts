// The run scheduler (#13): parallel runs with write leases, each landing on the session from its own run ref.
import { RunMergeSchema } from "@inspa/protocol";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RunCard, type RunEvent, RunEventSchema, RunQuestionSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listHeldRuns } from "../edit/held-runs.js";
import { applyRunEvent } from "../edit/run-events.js";
import { checkpoint, createSession, type Session } from "../session/session.js";
import { FakeAgent } from "./fake.js";
import { schedulerRunEvents } from "./scheduler-events.js";
import { heldStepRef, RunScheduler, runRef, type RunFixAttempt, type RunRecord, type RunSchedulerOptions, type RunWork } from "./scheduler.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const NAMES = ["A", "B", "C", "D"] as const;
const component = (name: string) => `export function ${name}() {\n  return (\n    <div className="${name.toLowerCase()}">${name}</div>\n  );\n}\n`;

let top: string;
/** The app lives in a subfolder of the repo, so run trees map root-relative files onto the repo's paths. */
let root: string;
let session: Session;
const schedulers: RunScheduler[] = [];

beforeEach(async () => {
  top = mkdtempSync(join(tmpdir(), "inspa-scheduler-"));
  root = join(top, "app");
  mkdirSync(join(root, "src"), { recursive: true });
  for (const n of NAMES) writeFileSync(join(root, "src", `${n}.tsx`), component(n));
  writeFileSync(join(root, "src", "tokens.css"), ":root {\n  --space-2: 8px;\n}\n");
  git(top, "init", "-q", "-b", "main");
  git(top, "add", "-A");
  git(top, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  session = await createSession(root, { name: "Runs" });
});
afterEach(() => {
  for (const s of schedulers.splice(0)) s.close();
  rmSync(top, { recursive: true, force: true });
});

function scheduler(opts: Partial<RunSchedulerOptions> = {}): RunScheduler {
  const s = new RunScheduler({ root, session: () => session, ...opts });
  schedulers.push(s);
  return s;
}

function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((r) => (open = r));
  return { promise, open };
}

async function until(cond: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const fake = new FakeAgent();
/** A run of the fake agent on `src/<name>.tsx`, held until `hold` resolves. */
function fakeWork(name: string, hold?: Promise<void>): RunWork {
  return async (ctx) => {
    await hold;
    const r = await fake.run(
      { prompt: "make it pop", context: { target: { file: `src/${name}.tsx`, line: 3, component: name } } },
      { cwd: ctx.root, signal: ctx.signal, onEvent: () => ctx.heartbeat() },
    );
    return { summary: r.summary, usage: r.usage };
  };
}

const ask = (name: string, work: RunWork, extra: { files?: string[] } = {}) => ({
  author: { agent: "fake" },
  prompt: `make ${name} pop`,
  targets: [`src/${name}.tsx:3`],
  scope: { files: extra.files ?? [`src/${name}.tsx`] },
  work,
});

const onSession = (file: string, at = session.ref) => git(top, "show", `${at}:app/${file}`);
const onDisk = (file: string) => readFileSync(join(root, file), "utf8");
const states = (runs: RunRecord[]) => runs.map((r) => r.state);

describe("RunScheduler (#13)", () => {
  it("runs 3 runs on separate files at once, and all 3 land on the session", async () => {
    const s = scheduler();
    const gates = ["A", "B", "C"].map(() => gate());
    const handles = ["A", "B", "C"].map((n, i) => s.submit(ask(n, fakeWork(n, gates[i]!.promise))));
    await until(() => s.list().every((r) => r.state === "running" && r.base), "3 running runs");
    expect(s.heldLeases().map((l) => l.write)).toEqual([["src/A.tsx"], ["src/B.tsx"], ["src/C.tsx"]]);
    expect(new Set(s.list().map((r) => r.base))).toEqual(new Set([session.checkpoints[0]!.sha]));

    // They finish in another order than they started.
    for (const i of [1, 2, 0]) gates[i]!.open();
    const done = await Promise.all(handles.map((h) => h.done));
    expect(states(done)).toEqual(["landed", "landed", "landed"]);
    expect(done.map((r) => r.landed?.how).sort()).toEqual(["fast-forward", "merge", "merge"]);
    expect(session.checkpoints).toHaveLength(4);
    expect(session.cur).toBe(3);
    for (const n of ["A", "B", "C"]) {
      expect(onSession(`src/${n}.tsx`)).toContain('data-inspa-edit="a"');
      expect(onDisk(`src/${n}.tsx`).trim()).toBe(onSession(`src/${n}.tsx`)); // `git` trims its output
    }
    expect(onSession("src/D.tsx")).toBe(component("D").trim());
    // Each run's step is on its own ref, from the base it started on, holding its own file only.
    for (const r of done) {
      expect(git(top, "rev-parse", runRef(r.id))).toBe(r.head);
      expect(git(top, "rev-parse", `${r.head}^`)).toBe(r.base);
      const changed = git(top, "diff", "--name-only", r.base!, r.head!);
      expect(changed).toBe(`app/${r.scope.files[0]}`);
    }
    expect(s.heldLeases()).toEqual([]);
    // Scheduler run refs share refs/inspa/runs/ with held runs, and are not mistaken for them.
    expect(await listHeldRuns(root)).toEqual([]);
  });

  it("says what a queued run waits for (RN-3 Waiting): the run holding its file, by name, and drops it once it starts", async () => {
    const seen: RunRecord[] = [];
    const s = scheduler({ onChange: (r) => seen.push(r) });
    const g1 = gate();
    const first = s.submit({ ...ask("A", fakeWork("A", g1.promise)), author: { person: "Maya", agent: "fake" } });
    const second = s.submit(ask("A", fakeWork("A"), { files: ["src/A.tsx", "src/B.tsx", "src/C.tsx"] }));
    // A third run on the same file waits behind the queued one; the one to name is still the holder.
    const third = s.submit({ ...ask("A", fakeWork("A")), author: { agent: "Claude Code" } });
    await until(() => first.record().state === "running", "the first run");
    expect(second.record().state).toBe("queued");
    expect(second.record().waitingOn).toEqual({ runId: first.id, holder: "Maya", scope: "A.tsx" });
    expect(third.record().waitingOn).toEqual({ runId: first.id, holder: "Maya", scope: "A.tsx" });
    // Listeners heard it, once per change (not on every pump).
    expect(seen.filter((r) => r.id === second.id && r.state === "queued" && r.waitingOn)).toHaveLength(1);
    g1.open();
    const [a, b, c] = await Promise.all([first.done, second.done, third.done]);
    expect(states([a, b, c])).toEqual(["landed", "landed", "landed"]);
    expect(b.waitingOn).toBeUndefined();
    // Once the first lands, the third waits on the second (which holds A now), named by its agent.
    const thirdWaits = seen.filter((r) => r.id === third.id && r.waitingOn).map((r) => r.waitingOn);
    expect(thirdWaits.at(-1)).toEqual({ runId: second.id, holder: "fake", scope: "A.tsx" });
    expect(seen.filter((r) => r.id === second.id && r.state === "running").every((r) => r.waitingOn === undefined)).toBe(true);
  });

  it("feeds the event socket: its records as protocol run events, and the queued card names the holder", async () => {
    const map = schedulerRunEvents();
    const events: RunEvent[] = [];
    const s = scheduler({ onChange: (r) => events.push(...map(r)) });
    const g1 = gate();
    const first = s.submit({ ...ask("A", fakeWork("A", g1.promise)), author: { person: "Maya", agent: "fake" } });
    const second = s.submit(ask("A", fakeWork("A")));
    await until(() => first.record().state === "running", "the first run");
    const queuedCard = events.reduce<readonly RunCard[]>((c, e) => applyRunEvent(c, e), []).find((c) => c.id === second.id);
    expect(queuedCard).toMatchObject({ state: "queued", waitingOn: { runId: first.id, holder: "Maya", scope: "A.tsx" } });
    g1.open();
    await Promise.all([first.done, second.done]);
    for (const e of events) expect(() => RunEventSchema.parse(e)).not.toThrow();
    const cards = events.reduce<readonly RunCard[]>((c, e) => applyRunEvent(c, e), []);
    expect(cards.map((c) => [c.id, c.state, c.waitingOn])).toEqual([
      [first.id, "landed", undefined],
      [second.id, "landed", undefined],
    ]);
  });

  it("names the files it waits for when it waits on more than one, and nothing when it only waits for a slot", async () => {
    const s = scheduler({ maxRuns: 1 });
    const g1 = gate();
    const first = s.submit(ask("A", fakeWork("A", g1.promise), { files: ["src/A.tsx", "src/B.tsx", "src/C.tsx"] }));
    const second = s.submit(ask("A", fakeWork("A"), { files: ["src/A.tsx", "src/B.tsx"] }));
    const free = s.submit(ask("D", fakeWork("D")));
    await until(() => first.record().state === "running", "the first run");
    expect(second.record().waitingOn).toEqual({ runId: first.id, holder: "fake", scope: "A.tsx and 1 more file" });
    expect(free.record().state).toBe("queued");
    expect(free.record().waitingOn).toBeUndefined(); // only a free slot: the Queued card, no holder
    g1.open();
    expect(states(await Promise.all([first.done, second.done, free.done]))).toEqual(["landed", "landed", "landed"]);
  });

  it("holds a 4th run on a free file in the queue until one of the 3 ends", async () => {
    const s = scheduler();
    const gates = NAMES.map(() => gate());
    const handles = NAMES.map((n, i) => s.submit(ask(n, fakeWork(n, gates[i]!.promise))));
    await until(() => s.list().filter((r) => r.state === "running").length === 3, "3 running runs");
    expect(states(s.list())).toEqual(["running", "running", "running", "queued"]);
    gates[3]!.open(); // D may go once it starts; it does not start yet
    await new Promise((r) => setTimeout(r, 100));
    expect(s.get(handles[3]!.id)?.state).toBe("queued");
    gates[1]!.open();
    expect((await handles[1]!.done).state).toBe("landed");
    expect((await handles[3]!.done).state).toBe("landed");
    gates[0]!.open();
    gates[2]!.open();
    expect(states(await Promise.all(handles.map((h) => h.done)))).toEqual(["landed", "landed", "landed", "landed"]);
    expect(session.checkpoints).toHaveLength(5);
  });

  it("serializes 2 runs on the same file: the second starts on the first's landed step", async () => {
    const s = scheduler();
    const g = gate();
    const first = s.submit(ask("A", fakeWork("A", g.promise)));
    const second = s.submit({
      ...ask("A", async (ctx) => {
        // It sees the first run's edit, and adds its own.
        writeFileSync(join(ctx.root, "src/A.tsx"), onDisk("src/A.tsx").replace(">A<", ">A, again<"));
        return { summary: "again" };
      }),
    });
    const other = s.submit(ask("B", fakeWork("B")));
    await until(() => s.get(first.id)?.state === "running", "the first run");
    expect(s.get(second.id)?.state).toBe("queued");
    // A run on another file is not held back by the queue.
    expect((await other.done).state).toBe("landed");
    expect(s.get(second.id)?.state).toBe("queued");

    g.open();
    const [a, b] = await Promise.all([first.done, second.done]);
    expect([a.state, b.state]).toEqual(["landed", "landed"]);
    expect(b.base).toBe(a.landed?.sha);
    expect(b.landed?.how).toBe("fast-forward");
    expect(Date.parse(b.startedAt!)).toBeGreaterThanOrEqual(Date.parse(a.endedAt!));
    const text = onSession("src/A.tsx");
    expect(text).toContain('data-inspa-edit="a"');
    expect(text).toContain(">A, again<");
    expect(session.checkpoints.map((c) => c.summary ?? null).slice(1)).toEqual([
      expect.stringMatching(/FakeAgent/),
      expect.stringMatching(/FakeAgent/),
      "again",
    ]);
  });

  it("keeps runs that overlap in the order they were asked", async () => {
    const s = scheduler();
    const g = gate();
    const first = s.submit(ask("A", fakeWork("A", g.promise)));
    // Wants A and B: waits for the first run.
    const both = s.submit(ask("A", fakeWork("A"), { files: ["src/A.tsx", "src/B.tsx"] }));
    // Wants only B, which is free, but the run asked before it wants B too: it waits its turn.
    const later = s.submit(ask("B", fakeWork("B")));
    await until(() => s.get(first.id)?.state === "running", "the first run");
    await new Promise((r) => setTimeout(r, 50));
    expect(states(s.list())).toEqual(["running", "queued", "queued"]);
    g.open();
    const [, b, c] = await Promise.all([first.done, both.done, later.done]);
    expect([b.state, c.state]).toEqual(["landed", "landed"]);
    expect(Date.parse(c.startedAt!)).toBeGreaterThanOrEqual(Date.parse(b.endedAt!));
  });

  it("releases a crashed run's lease at once; its partial commits stay on its ref", async () => {
    const s = scheduler(); // a 30 s lease: the crash releases it, not the expiry
    const crashed = s.submit(
      ask("A", async (ctx) => {
        writeFileSync(join(ctx.root, "src/A.tsx"), component("A").replace(">A<", ">half done<"));
        await ctx.commit("half way");
        throw new Error("FakeAgent exited with code 1");
      }),
    );
    const next = s.submit(ask("A", fakeWork("A")));
    const c = await crashed.done;
    expect(c.state).toBe("failed");
    expect(c.error).toBe("FakeAgent exited with code 1");
    expect(c.head).toBeTruthy();
    expect(git(top, "rev-parse", runRef(c.id))).toBe(c.head);
    expect(git(top, "show", `${c.head}:app/src/A.tsx`)).toContain(">half done<");
    expect(session.checkpoints).toHaveLength(1); // a failed run does not land

    const n = await next.done;
    expect(n.state).toBe("landed");
    expect(Date.parse(n.endedAt!) - Date.parse(c.endedAt!)).toBeLessThan(10_000);
    expect(session.checkpoints).toHaveLength(2);
  });

  it("fails a run that stops heartbeating once its lease expires; it can no longer commit or land", async () => {
    let clock = Date.now();
    const s = scheduler({ now: () => clock, sweepMs: 10 }); // the 30 s lease, on a clock the test moves
    const wake = gate();
    let late: unknown;
    const dead = s.submit({
      ...ask("A", async (ctx) => {
        writeFileSync(join(ctx.root, "src/A.tsx"), component("A").replace(">A<", ">before the crash<"));
        await ctx.commit("before the crash");
        await wake.promise; // hung: no heartbeat from here on
        try {
          await ctx.commit("after");
        } catch (e) {
          late = e;
        }
        return { summary: "woke up" };
      }),
      heartbeat: "manual",
    });
    const next = s.submit(ask("B", fakeWork("B"), { files: ["src/A.tsx", "src/B.tsx"] }));
    await until(() => !!s.get(dead.id)?.head, "the first commit");
    const head = s.get(dead.id)!.head!;
    clock += 29_000;
    await new Promise((r) => setTimeout(r, 50));
    expect(s.get(dead.id)?.state).toBe("running");
    expect(s.get(next.id)?.state).toBe("queued");
    clock += 2_000; // 31 s since its last sign of life
    const d = await dead.done;
    expect(d.state).toBe("failed");
    expect(d.error).toMatch(/lease expired: no heartbeat for 30 s/);
    expect(d.head).toBe(head);
    expect(git(top, "show", `${head}:app/src/A.tsx`)).toContain(">before the crash<");
    expect((await next.done).state).toBe("landed");

    wake.open();
    await until(() => late !== undefined, "the zombie's commit");
    expect(String(late)).toMatch(/ended \(failed\)/);
    expect(git(top, "rev-parse", runRef(d.id))).toBe(head);
    expect(s.get(d.id)?.state).toBe("failed");
    expect(session.checkpoints).toHaveLength(2);
  });

  it("keeps an in-process run alive while its work is going, past the lease's lifetime", async () => {
    let clock = Date.now();
    const s = scheduler({ now: () => clock, sweepMs: 10 });
    const g = gate();
    const h = s.submit(ask("A", fakeWork("A", g.promise)));
    await until(() => s.get(h.id)?.state === "running", "the run");
    for (let i = 0; i < 4; i++) {
      clock += 20_000;
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(s.get(h.id)?.state).toBe("running");
    g.open();
    expect((await h.done).state).toBe("landed");
  });

  it("ends a run in conflict when the session changed its file meanwhile; the session is left as it was", async () => {
    const s = scheduler();
    const wrote = gate();
    const go = gate();
    const h = s.submit({
      ...ask("A", async (ctx) => {
        writeFileSync(join(ctx.root, "src/A.tsx"), component("A").replace(">A<", ">by the run<"));
        await ctx.commit();
        wrote.open();
        await go.promise;
        writeFileSync(join(ctx.root, "src/A.tsx"), component("A").replace(">A<", ">by the run<"));
        return { summary: "run" };
      }),
      author: { person: "Sam", agent: "fake" },
    });
    await wrote.promise;
    writeFileSync(join(root, "src/A.tsx"), component("A").replace(">A<", ">by hand<"));
    const hand = await checkpoint(session, { kind: "manual", summary: "hand", author: { person: "Maya" } });
    go.open();
    const r = await h.done;
    expect(r.state).toBe("conflict");
    expect(r.conflict).toEqual({ files: ["src/A.tsx"] });
    // The merge card (RN-7): the element both changed, as the run has it and as the session has it.
    expect(RunMergeSchema.safeParse(r.merge).success).toBe(true);
    expect(r.merge).toEqual({
      element: "A",
      ours: { who: "Sam's", runId: r.id, source: '<div className="a">by the run</div>', location: "src/A.tsx:3:5" },
      theirs: { who: "Maya's", source: '<div className="a">by hand</div>', location: "src/A.tsx:3:5" },
    });
    expect(session.checkpoints.at(-1)?.sha).toBe(hand.sha);
    expect(git(top, "rev-parse", session.ref)).toBe(hand.sha);
    expect(git(top, "show", `${runRef(r.id)}:app/src/A.tsx`)).toContain(">by the run<");
    expect(s.heldLeases()).toEqual([]);
  });

  it("a conflict on a file with no JSX shows the lines both changed, and names nobody it does not know", async () => {
    const s = scheduler();
    const wrote = gate();
    const go = gate();
    const h = s.submit(
      ask(
        "tokens",
        async (ctx) => {
          writeFileSync(join(ctx.root, "src/tokens.css"), ":root {\n  --space-2: 10px;\n}\n");
          await ctx.commit();
          wrote.open();
          await go.promise;
          writeFileSync(join(ctx.root, "src/tokens.css"), ":root {\n  --space-2: 10px;\n}\n");
        },
        { files: ["src/tokens.css"] },
      ),
    );
    await wrote.promise;
    writeFileSync(join(root, "src/tokens.css"), ":root {\n  --space-2: 12px;\n}\n");
    git(top, "config", "user.name", ""); // the step names no person, whatever the host's git says
    await checkpoint(session, { kind: "tokens", summary: "hand", author: { agent: "claude" } });
    go.open();
    const r = await h.done;
    expect(r.state).toBe("conflict");
    expect(RunMergeSchema.safeParse(r.merge).success).toBe(true);
    expect(r.merge).toEqual({
      element: "tokens",
      ours: { who: "This run's", runId: r.id, source: "  --space-2: 10px;", location: "src/tokens.css:2" },
      theirs: { who: "Another agent's", source: "  --space-2: 12px;", location: "src/tokens.css:2" },
    });
  });

  it("stops runs: a queued one never starts, a running one is aborted", async () => {
    const s = scheduler();
    let aborted = false;
    let working = false;
    const running = s.submit(
      ask("A", async (ctx) => {
        working = true;
        await new Promise<void>((r) => ctx.signal.addEventListener("abort", () => r(), { once: true }));
        aborted = true;
      }),
    );
    let started = false;
    const queued = s.submit(
      ask("A", async () => {
        started = true;
      }),
    );
    // `running` is set once its lease is taken; its work starts once the scheduler has noted where its files start.
    await until(() => s.get(running.id)?.state === "running" && working, "the running run");
    expect(queued.stop("Not now")).toBe(true);
    expect((await queued.done).state).toBe("stopped");
    running.stop();
    const r = await running.done;
    expect([r.state, r.error]).toEqual(["stopped", "Stopped"]);
    await until(() => aborted, "the abort");
    expect(started).toBe(false);
    expect(s.heldLeases()).toEqual([]);
    expect(session.checkpoints).toHaveLength(1);
  });

  it("lands nothing for a run that changed nothing, and tells listeners each state", async () => {
    const seen: string[] = [];
    const s = scheduler({ onChange: (r) => seen.push(r.state) });
    const r = await s.submit(ask("A", async () => ({ summary: "nothing to do" }))).done;
    expect(r.state).toBe("landed");
    expect(r.head).toBeUndefined();
    expect(r.landed).toBeUndefined();
    expect(session.checkpoints).toHaveLength(1);
    expect([...new Set(seen)]).toEqual(["queued", "running", "landing", "landed"]);
  });

  it("refuses bad run ids and scopes", () => {
    const s = scheduler();
    expect(() => s.submit({ ...ask("A", async () => undefined), id: "../x" })).toThrow(/Not a run id/);
    expect(() => s.submit({ ...ask("A", async () => undefined), scope: { files: [] } })).toThrow(/at least one file/);
    expect(() => s.submit({ ...ask("A", async () => undefined), scope: { files: ["../outside.ts"] } })).toThrow(/root-relative/);
  });
});

describe("RunScheduler queue and budgets (#14)", () => {
  it("asks one prompt over many targets: one run per target, each landing as its own step", async () => {
    const s = scheduler();
    const runs = s.enqueue({
      author: { agent: "fake" },
      prompt: "make it pop",
      targets: ["A", "B", "C"].map((n) => ({ target: `src/${n}.tsx:3`, scope: { files: [`src/${n}.tsx`] }, work: fakeWork(n) })),
    });
    expect(runs).toHaveLength(3);
    const done = await Promise.all(runs.map((r) => r.done));
    expect(done.map((r) => [r.state, r.prompt, r.targets, r.scope.files])).toEqual(
      ["A", "B", "C"].map((n) => ["landed", "make it pop", [`src/${n}.tsx:3`], [`src/${n}.tsx`]]),
    );
    expect(session.checkpoints).toHaveLength(4);
    for (const n of ["A", "B", "C"]) expect(onSession(`src/${n}.tsx`)).toContain("data-inspa-edit");
  });

  it("asks none of the targets when one of them is bad", () => {
    const s = scheduler();
    const t = (n: string, files = [`src/${n}.tsx`], id?: string) => ({
      ...(id ? { id } : {}),
      target: `src/${n}.tsx:3`,
      scope: { files },
      work: async () => undefined,
    });
    expect(() => s.enqueue({ author: { agent: "fake" }, prompt: "p", targets: [t("A"), t("B", [])] })).toThrow(/at least one file/);
    expect(() => s.enqueue({ author: { agent: "fake" }, prompt: "p", targets: [t("A", undefined, "x"), t("B", undefined, "x")] })).toThrow(/already exists/);
    expect(() => s.enqueue({ author: { agent: "fake" }, prompt: "p", targets: [] })).toThrow(/at least one target/);
    expect(s.list()).toEqual([]);
  });

  it("reorders the queue: the run moved to the front starts next; running runs keep their place", async () => {
    const s = scheduler({ maxRuns: 1 });
    const queues: string[][] = [];
    s.subscribeQueue((q) => queues.push(q));
    const hold = gate();
    const started: string[] = [];
    const work =
      (n: string, h?: Promise<void>): RunWork =>
      async (ctx) => {
        started.push(n);
        return fakeWork(n, h)(ctx);
      };
    const first = s.submit({ ...ask("A", work("A", hold.promise)), id: "run-a" });
    s.submit({ ...ask("B", work("B")), id: "run-b" });
    s.submit({ ...ask("C", work("C")), id: "run-c" });
    s.submit({ ...ask("D", work("D")), id: "run-d" });
    await until(() => s.get(first.id)?.state === "running", "the first run");
    expect(s.queued()).toEqual(["run-b", "run-c", "run-d"]);
    expect(s.reorder(["run-a"])).toBe(false); // running, not queued
    expect(s.reorder(["run-d", "run-d"])).toBe(false);
    expect(s.reorder(["run-d"])).toBe(true);
    expect(s.queued()).toEqual(["run-d", "run-b", "run-c"]);
    expect(s.list().map((r) => r.id)).toEqual(["run-a", "run-d", "run-b", "run-c"]);
    hold.open();
    await until(() => s.list().every((r) => r.state === "landed"), "every run to land");
    expect(started).toEqual(["A", "D", "B", "C"]);
    expect(queues).toContainEqual(["run-d", "run-b", "run-c"]);
    expect(queues.at(-1)).toEqual([]);
  });

  it("cancels one run and stops all the others, saying which it stopped", async () => {
    const s = scheduler({ maxRuns: 1 });
    const hold = gate();
    const a = s.submit({ ...ask("A", fakeWork("A", hold.promise)), id: "run-a" });
    s.submit({ ...ask("B", fakeWork("B")), id: "run-b" });
    s.submit({ ...ask("C", fakeWork("C")), id: "run-c" });
    await until(() => s.get(a.id)?.state === "running", "the first run");
    expect(s.cancel("run-b")).toBe(true);
    expect(s.cancel("run-b")).toBe(false);
    expect(s.get("run-b")).toMatchObject({ state: "stopped", error: "Cancelled" });
    expect(s.stopAll()).toEqual(["run-a", "run-c"]);
    expect(s.list().map((r) => r.state)).toEqual(["stopped", "stopped", "stopped"]);
    expect(s.queued()).toEqual([]);
    hold.open();
    expect(session.checkpoints).toHaveLength(1);
  });

  it("stops a run at its token ceiling using the usage its steps recorded; its steps stay on its ref", async () => {
    const s = scheduler();
    let thirdStep = false;
    const r = await s.submit({
      ...ask("A", async (ctx) => {
        writeFileSync(join(root, "src/A.tsx"), component("A").replace("A</div>", "A1</div>"));
        await ctx.commit("step 1", { provider: "fake", inputTokens: 100, outputTokens: 20 });
        writeFileSync(join(root, "src/A.tsx"), component("A").replace("A</div>", "A2</div>"));
        await ctx.commit("step 2", { provider: "fake", inputTokens: 100, outputTokens: 20 });
        thirdStep = true;
        return { summary: "never" };
      }),
      budget: { tokens: 200 },
    }).done;
    expect([r.state, r.stopReason]).toEqual(["stopped", "budget"]);
    expect(r.error).toMatch(/budget of 200 tokens \(240 used\)/);
    expect(r.usage).toMatchObject({ inputTokens: 200, outputTokens: 40 });
    expect(thirdStep).toBe(false);
    expect(git(top, "show", `${runRef(r.id)}:app/src/A.tsx`)).toContain("A2</div>");
    expect(git(top, "rev-list", "--count", `${r.base}..${runRef(r.id)}`)).toBe("2");
    expect(session.checkpoints).toHaveLength(1);
    expect(s.heldLeases()).toEqual([]);
  });

  it("does not land a run whose final usage crossed its dollar ceiling; one under it lands", async () => {
    const s = scheduler();
    const over = await s.submit({ ...ask("A", fakeWork("A")), budget: { usd: 0.001 } }).done;
    expect([over.state, over.stopReason]).toEqual(["stopped", "budget"]);
    expect(over.head).toBeDefined();
    expect(session.checkpoints).toHaveLength(1);
    const under = await s.submit({ ...ask("B", fakeWork("B")), budget: { usd: 1, tokens: 1000 } }).done;
    expect(under.state).toBe("landed");
    expect(under.stopReason).toBeUndefined();
    expect(session.checkpoints).toHaveLength(2);
  });

  it("stops at the session's ceiling: the run that reaches it stops, queued runs wait until it is raised", async () => {
    let ceiling: { tokens?: number; usd?: number } | undefined = { tokens: 250 };
    const s = scheduler({ sessionBudget: () => ceiling, sweepMs: 10 });
    const step = (name: string, tokens: number) => async (ctx: Parameters<RunWork>[0]) => {
      writeFileSync(join(root, `src/${name}.tsx`), component(name).replace(`${name}</div>`, `${name}1</div>`));
      await ctx.commit("step 1", { provider: "fake", inputTokens: tokens, outputTokens: 0 });
      return { summary: `${name} done`, usage: { provider: "fake", inputTokens: tokens, outputTokens: 0 } };
    };
    // A uses 200 of the session's 250 and lands.
    const a = await s.submit(ask("A", step("A", 200))).done;
    expect(a.state).toBe("landed");
    expect(s.sessionUsage().tokens).toBe(200);
    // B's step takes the session to 300: B stops there, its step kept on its ref, and does not land.
    const b = await s.submit(ask("B", step("B", 100))).done;
    expect([b.state, b.stopReason]).toEqual(["stopped", "budget"]);
    expect(b.error).toMatch(/session reached its budget of 250 tokens \(300 used by its runs\)/);
    expect(git(top, "rev-list", "--count", `${b.base}..${runRef(b.id)}`)).toBe("1");
    expect(session.checkpoints).toHaveLength(2);
    // C, on free files with a free slot, stays queued and names no run in its way.
    const c = s.submit(ask("C", step("C", 10)));
    await new Promise((r) => setTimeout(r, 100));
    expect(s.get(c.id)?.state).toBe("queued");
    expect(s.get(c.id)?.waitingOn).toBeUndefined();
    expect(s.queued()).toEqual([c.id]);
    // A manual-heartbeat claim (an MCP client in the user's terminal) is still granted.
    const claim = s.submit({
      author: { agent: "claude-code" },
      prompt: "",
      targets: [],
      scope: { files: ["src/D.tsx"] },
      heartbeat: "manual",
      work: () => new Promise(() => {}),
    });
    await until(() => s.get(claim.id)?.state === "running", "the claim granted");
    s.cancel(claim.id);
    // Raising the ceiling starts C at the next sweep.
    ceiling = { tokens: 1000 };
    expect((await c.done).state).toBe("landed");
    expect(s.sessionUsage().tokens).toBe(310);
    // Taking it off too; a dollar ceiling counts each run's reported cost.
    ceiling = { usd: 0.5 };
    const d = await s.submit(
      ask("A", async (ctx) => {
        await ctx.commit("costly", { provider: "fake", costUsd: 0.6 });
        return { summary: "never" };
      }),
    ).done;
    expect([d.state, d.stopReason]).toEqual(["stopped", "budget"]);
    expect(d.error).toMatch(/session reached its budget of \$0.5/);
    ceiling = undefined;
    expect((await s.submit(ask("B", step("B", 5))).done).state).toBe("landed");
  });
});

/**
 * Landing on the gits the product supports (MIN_GIT_VERSION 2.23, packages/cli/src/launcher/git-preflight.ts). A `git`
 * shim first on PATH acts like an older git: a `merge-tree` call that carries a denied flag exits 129, as an unknown
 * option does. `--merge-base` is git 2.40 (stock macOS git is 2.39.5); `--write-tree` is git 2.38.
 */
describe.skipIf(process.platform === "win32")("RunScheduler landing on older git (#13)", () => {
  let shim: string;
  let log: string;
  beforeEach(() => {
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    shim = mkdtempSync(join(tmpdir(), "inspa-git-shim-"));
    log = join(shim, "merge-tree.log");
    writeFileSync(
      join(shim, "git"),
      [
        "#!/bin/sh",
        'for a in "$@"; do',
        '  if [ "$a" = merge-tree ]; then',
        '    printf "%s\\n" "$*" >> "$INSPA_TEST_GIT_LOG"',
        '    for b in "$@"; do for d in $INSPA_TEST_GIT_DENY; do',
        '      if [ "$b" = "$d" ]; then echo "error: unknown option $d" >&2; exit 129; fi',
        "    done; done",
        "  fi",
        "done",
        `exec "${real}" "$@"`,
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    vi.stubEnv("PATH", `${shim}:${process.env.PATH ?? ""}`);
    vi.stubEnv("INSPA_TEST_GIT_LOG", log);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(shim, { recursive: true, force: true });
  });
  const calls = () => readFileSync(log, "utf8").trim().split("\n");

  it("shows one element twice when the run and a hand edit changed different lines of it (RN-7)", async () => {
    vi.stubEnv("INSPA_TEST_GIT_DENY", "--write-tree");
    const multi = (cls: string, label: string) => `export function A() {\n  return (\n    <div className="${cls}">\n      ${label}\n    </div>\n  );\n}\n`;
    writeFileSync(join(root, "src/A.tsx"), multi("a", "A"));
    await checkpoint(session, { kind: "manual", summary: "multi-line", author: { person: "Maya" } });
    const s = scheduler();
    const wrote = gate();
    const go = gate();
    const h = s.submit(
      ask("A", async (ctx) => {
        writeFileSync(join(ctx.root, "src/A.tsx"), multi("run", "A"));
        await ctx.commit();
        wrote.open();
        await go.promise;
        writeFileSync(join(ctx.root, "src/A.tsx"), multi("run", "A"));
      }),
    );
    await wrote.promise;
    writeFileSync(join(root, "src/A.tsx"), multi("a", "by hand"));
    await checkpoint(session, { kind: "manual", summary: "hand", author: { person: "Maya" } });
    go.open();
    const r = await h.done;
    expect(r.state).toBe("conflict");
    expect(RunMergeSchema.safeParse(r.merge).success).toBe(true);
    expect(r.merge).toMatchObject({
      element: "A",
      ours: { source: '<div className="run">\n      A\n    </div>', location: "src/A.tsx:3:5" },
      theirs: { who: "Maya's", source: '<div className="a">\n      by hand\n    </div>', location: "src/A.tsx:3:5" },
    });
  });

  async function threeRuns(): Promise<void> {
    const s = scheduler();
    const gates = ["A", "B", "C"].map(() => gate());
    const handles = ["A", "B", "C"].map((n, i) => s.submit(ask(n, fakeWork(n, gates[i]!.promise))));
    await until(() => s.list().every((r) => r.state === "running" && r.base), "3 running runs");
    for (const i of [1, 2, 0]) gates[i]!.open();
    const done = await Promise.all(handles.map((h) => h.done));
    expect(states(done)).toEqual(["landed", "landed", "landed"]);
    expect(done.map((r) => r.landed?.how).sort()).toEqual(["fast-forward", "merge", "merge"]);
    expect(session.checkpoints).toHaveLength(4);
    for (const n of ["A", "B", "C"]) expect(onSession(`src/${n}.tsx`)).toContain('data-inspa-edit="a"');
    expect(onSession("src/D.tsx")).toBe(component("D").trim());
    expect(s.heldLeases()).toEqual([]);
  }

  it("lands merges without merge-tree --merge-base (git 2.38-2.39, stock macOS)", async () => {
    vi.stubEnv("INSPA_TEST_GIT_DENY", "--merge-base");
    await threeRuns();
    // The flags landing calls are pinned: nothing newer than git 2.38's merge-tree.
    expect(calls()).toHaveLength(2);
    for (const c of calls()) expect(c).toMatch(/ merge-tree --write-tree --name-only --no-messages [0-9a-f]{40} [0-9a-f]{40}$/);
  });

  it("lands merges without merge-tree --write-tree (git older than 2.38), through read-tree", async () => {
    vi.stubEnv("INSPA_TEST_GIT_DENY", "--write-tree");
    await threeRuns();
    expect(calls()).toHaveLength(2); // tried, refused, fell back
  });

  it("still ends a run in conflict on a git older than 2.38", async () => {
    vi.stubEnv("INSPA_TEST_GIT_DENY", "--write-tree");
    const s = scheduler();
    const wrote = gate();
    const go = gate();
    const h = s.submit(
      ask("A", async (ctx) => {
        writeFileSync(join(ctx.root, "src/A.tsx"), component("A").replace(">A<", ">by the run<"));
        await ctx.commit();
        wrote.open();
        await go.promise;
        writeFileSync(join(ctx.root, "src/A.tsx"), component("A").replace(">A<", ">by the run<"));
        return { summary: "run" };
      }),
    );
    await wrote.promise;
    writeFileSync(join(root, "src/A.tsx"), component("A").replace(">A<", ">by hand<"));
    const hand = await checkpoint(session, { kind: "manual", summary: "hand" });
    go.open();
    const r = await h.done;
    expect(r.state).toBe("conflict");
    expect(r.conflict).toEqual({ files: ["src/A.tsx"] });
    expect(git(top, "rev-parse", session.ref)).toBe(hand.sha);
    expect(calls()).toHaveLength(1);
  });
});

describe("RunScheduler: a question, and a failed step held back (RN-6, RN-10, #443)", () => {
  it("a fake run that asks waits on the question past its lease, and goes on once it is answered", async () => {
    const s = scheduler({ leaseTtlMs: 100, sweepMs: 10 });
    let answer: string | undefined;
    const h = s.submit(
      ask("A", async (ctx) => {
        answer = await ctx.ask({ questionId: "q1", text: "Every tab, or only All?", quickAnswers: ["Every tab", "Only All"], target: "src/A.tsx:3" });
        return fakeWork("A")(ctx);
      }),
    );
    await until(() => s.get(h.id)?.state === "waiting", "the run to wait");
    expect(s.get(h.id)?.question).toEqual({
      questionId: "q1",
      text: "Every tab, or only All?",
      quickAnswers: ["Every tab", "Only All"],
      target: "src/A.tsx:3",
    });
    expect(RunQuestionSchema.safeParse(s.get(h.id)?.question).success).toBe(true);
    // Several lease lifetimes go by: a run waiting on a person keeps its lease and never guesses past the question.
    await new Promise((r) => setTimeout(r, 400));
    expect(s.get(h.id)?.state).toBe("waiting");
    expect(answer).toBeUndefined();
    expect(onDisk("src/A.tsx")).toBe(component("A"));
    expect(s.heldLeases().map((l) => l.write)).toEqual([["src/A.tsx"]]);

    expect(s.answer("nope", "q1", "Every tab")).toBe("not-found");
    expect(s.answer(h.id, "q2", "Every tab")).toBe("not-asked");
    expect(s.answer(h.id, "q1", "Every tab")).toBe("ok");
    expect(s.get(h.id)?.question).toBeUndefined();
    const r = await h.done;
    expect(answer).toBe("Every tab");
    expect(r.state).toBe("landed");
    expect(onSession("src/A.tsx")).toContain('data-inspa-edit="a"');
    expect(s.answer(h.id, "q1", "again")).toBe("not-asked");
  });

  it("refuses a question it cannot show, and a second one while it waits", async () => {
    const s = scheduler();
    const errors: string[] = [];
    const h = s.submit(
      ask("A", async (ctx) => {
        for (const q of [
          { text: "  " },
          { questionId: "bad id", text: "Why?" },
          { text: "Which?", quickAnswers: ["1", "2", "3", "4", "5", "6", "7"] },
          { text: "Which?", quickAnswers: ["", "a\nb"], target: "   " },
        ])
          await ctx.ask(q).catch((e: Error) => errors.push(e.message));
        const first = ctx.ask({ text: "Which one?" });
        await ctx.ask({ text: "And this?" }).catch((e: Error) => errors.push(e.message));
        return { summary: await first };
      }),
    );
    await until(() => s.get(h.id)?.state === "waiting", "the run to wait");
    expect(errors).toHaveLength(5);
    expect(errors[4]).toMatch(/already waits/);
    const q = s.get(h.id)!.question!;
    expect(q.questionId).toMatch(/^q-/);
    expect(s.answer(h.id, q.questionId, "that one")).toBe("ok");
    expect((await h.done).state).toBe("landed");
  });

  it("stopping a waiting run ends its question", async () => {
    const s = scheduler();
    let asked: Promise<string> | undefined;
    const h = s.submit(
      ask("A", async (ctx) => {
        asked = ctx.ask({ questionId: "q1", text: "Which one?" });
        return { summary: await asked };
      }),
    );
    await until(() => s.get(h.id)?.state === "waiting", "the run to wait");
    expect(s.stop(h.id)).toBe(true);
    const r = await h.done;
    expect(r.state).toBe("stopped");
    expect(r.question).toBeUndefined();
    await expect(asked).rejects.toThrow(/ended/);
    expect(s.answer(h.id, "q1", "late")).toBe("not-asked");
    expect(s.heldLeases()).toEqual([]);
  });

  it("a failing fake step leaves the session head where it was, with the failure detail and its three choices", async () => {
    const s = scheduler();
    const before = { len: session.checkpoints.length, cur: session.cur, sha: git(top, "rev-parse", session.ref) };
    const h = s.submit(
      ask("A", async (ctx) => {
        await fakeWork("A")(ctx);
        await ctx.commit("step 1");
        writeFileSync(join(ctx.root, "src/A.tsx"), "export function A( {\n");
        throw new TypeError("Unexpected token (1:20)");
      }),
    );
    const r = await h.done;
    expect(r.state).toBe("failed");
    expect(r.failure).toEqual({
      step: 2,
      error: { kind: "TypeError", message: "Unexpected token (1:20)" },
      triedFix: false,
      choices: ["fix", "undo-step", "retry-from-last-good"],
      ref: heldStepRef(h.id),
    });
    expect({ len: session.checkpoints.length, cur: session.cur, sha: git(top, "rev-parse", session.ref) }).toEqual(before);
    // The held step never reached the run's ref either: the ref holds its last good step.
    expect(git(top, "show", `${r.head}:app/src/A.tsx`)).toContain('data-inspa-edit="a"');
  });

  it("a run that fails on its first step offers no retry from a last good step", async () => {
    const s = scheduler();
    const r = await s.submit(
      ask("A", async () => {
        throw new Error("");
      }),
    ).done;
    expect(r.failure).toEqual({ step: 1, error: { message: "The agent's step failed." }, triedFix: false, choices: ["fix", "undo-step"] });
    expect(session.checkpoints).toHaveLength(1);
    expect(r.heldStep).toBeUndefined(); // it changed nothing, so nothing is held
  });

  it("a failed run's broken file is not landed by the next run (QA repro on #443)", async () => {
    const s = scheduler();
    const r1 = await s.submit(
      ask("A", async (ctx) => {
        writeFileSync(join(ctx.root, "src/A.tsx"), "export function A( {\n");
        throw new TypeError("Unexpected token");
      }),
    ).done;
    const r2 = await s.submit(ask("B", fakeWork("B"), { files: ["src/A.tsx", "src/B.tsx"] })).done;
    expect([r1.state, r2.state, onSession("src/A.tsx").includes("A( {")]).toEqual(["failed", "landed", false]);
    expect(onSession("src/B.tsx")).toContain("data-inspa-edit=");
  });

  it("holds the failed step on its own ref and puts the run's files back as they were at its last good step", async () => {
    const s = scheduler();
    const r = await s.submit(
      ask(
        "A",
        async (ctx) => {
          await fakeWork("A")(ctx);
          await ctx.commit("step 1");
          writeFileSync(join(ctx.root, "src/A.tsx"), "export function A( {\n");
          writeFileSync(join(ctx.root, "src/New.tsx"), "export const New = 1;\n");
          rmSync(join(ctx.root, "src/tokens.css"));
          throw new SyntaxError("Unexpected token");
        },
        { files: ["src/A.tsx", "src/New.tsx", "src/tokens.css"] },
      ),
    ).done;
    expect(r.state).toBe("failed");
    expect(r.failure?.ref).toBe(heldStepRef(r.id));
    // On disk: the last good step (step 1, the run's head), not the broken one, and not the base.
    expect(onDisk("src/A.tsx")).toBe(`${git(top, "show", `${r.head}:app/src/A.tsx`)}\n`);
    expect(onDisk("src/A.tsx")).toContain('data-inspa-edit="a"');
    expect(existsSync(join(root, "src/New.tsx"))).toBe(false);
    expect(onDisk("src/tokens.css")).toBe(":root {\n  --space-2: 8px;\n}\n");
    // The held step is kept, on top of the last good one, so fix / undo-step have something to work from.
    expect(r.heldStep).toBe(git(top, "rev-parse", heldStepRef(r.id)));
    expect(git(top, "rev-parse", `${r.heldStep}^`)).toBe(r.head);
    expect(git(top, "show", `${r.heldStep}:app/src/A.tsx`)).toBe("export function A( {");
    expect(git(top, "show", `${r.heldStep}:app/src/New.tsx`)).toBe("export const New = 1;");
    expect(git(top, "ls-tree", "--name-only", r.heldStep!, "app/src/tokens.css")).toBe("");
    // The run's ref and the session are untouched, and a held step is not listed as a held run.
    expect(git(top, "rev-parse", runRef(r.id))).toBe(r.head);
    expect(session.checkpoints).toHaveLength(1);
    expect(await listHeldRuns(root)).toEqual([]);
    expect(s.heldLeases()).toEqual([]);
  });

  it("a run that fails on its first step goes back to its base on disk", async () => {
    const s = scheduler();
    const r = await s.submit(
      ask("A", async (ctx) => {
        writeFileSync(join(ctx.root, "src/A.tsx"), "export function A( {\n");
        throw new Error("boom");
      }),
    ).done;
    expect(r.state).toBe("failed");
    expect(r.head).toBeUndefined();
    expect(onDisk("src/A.tsx")).toBe(component("A"));
    expect(git(top, "rev-parse", `${r.heldStep}^`)).toBe(r.base);
    expect(git(top, "show", `${r.heldStep}:app/src/A.tsx`)).toBe("export function A( {");
  });

  it("putting a failed first step back keeps a hand edit made before the run, and a file it never touched", async () => {
    const handEdit = component("A").replace(">A<", ">Hand<");
    writeFileSync(join(root, "src/A.tsx"), handEdit); // not on any checkpoint
    writeFileSync(join(root, "src/Draft.tsx"), "export const Draft = 1;\n"); // untracked
    const s = scheduler();
    const r = await s.submit(
      ask(
        "A",
        async (ctx) => {
          writeFileSync(join(ctx.root, "src/A.tsx"), "export function A( {\n");
          throw new Error("boom");
        },
        { files: ["src/A.tsx", "src/Draft.tsx"] },
      ),
    ).done;
    expect(r.state).toBe("failed");
    expect(onDisk("src/A.tsx")).toBe(handEdit);
    expect(onDisk("src/Draft.tsx")).toBe("export const Draft = 1;\n");
    expect(r.failure?.ref).toBe(heldStepRef(r.id));
    expect(git(top, "show", `${r.heldStep}:app/src/A.tsx`)).toBe("export function A( {");
  });

  it("the agent tries one fix itself first: a fix that works lands the run with no failure card", async () => {
    const s = scheduler();
    const attempts: RunFixAttempt[] = [];
    let brokenOnDisk = "";
    const r = await s.submit({
      ...ask("A", async (ctx) => {
        await fakeWork("A")(ctx);
        await ctx.commit("step 1", { provider: "fake", inputTokens: 10 });
        writeFileSync(join(ctx.root, "src/A.tsx"), "export function A( {\n");
        throw new TypeError("Unexpected token (1:20)");
      }),
      fix: async (ctx, failed) => {
        attempts.push(failed);
        brokenOnDisk = readFileSync(join(ctx.root, "src/A.tsx"), "utf8"); // it fixes the broken files as they are
        writeFileSync(join(ctx.root, "src/A.tsx"), component("A").replace(">A<", ">Fixed<"));
        return { summary: "fixed the syntax error", usage: { provider: "fake", inputTokens: 5 } };
      },
    }).done;
    expect(r.usage?.inputTokens).toBe(15); // the fix's share adds to the run's, never replaces it
    expect(attempts).toEqual([{ step: 2, error: { kind: "TypeError", message: "Unexpected token (1:20)" } }]);
    expect(brokenOnDisk).toBe("export function A( {\n");
    expect(r.state).toBe("landed");
    expect(r.failure).toBeUndefined();
    expect(onSession("src/A.tsx")).toContain(">Fixed<");
    expect(git(top, "for-each-ref", heldStepRef(r.id))).toBe(""); // nothing held
  });

  it("a fix that fails too holds the step back with triedFix and the fix's error; the session never moves", async () => {
    const s = scheduler();
    const before = { len: session.checkpoints.length, sha: git(top, "rev-parse", session.ref) };
    let fixes = 0;
    const r = await s.submit({
      ...ask("A", async (ctx) => {
        await fakeWork("A")(ctx);
        await ctx.commit("step 1");
        writeFileSync(join(ctx.root, "src/A.tsx"), "export function A( {\n");
        throw new TypeError("Unexpected token (1:20)");
      }),
      fix: async (ctx) => {
        fixes++;
        writeFileSync(join(ctx.root, "src/A.tsx"), "export function A() { return <div>; }\n");
        throw new SyntaxError("Unterminated JSX contents (1:36)");
      },
    }).done;
    expect(fixes).toBe(1); // one try, never a loop
    expect(r.state).toBe("failed");
    expect(r.failure).toEqual({
      step: 2,
      error: { kind: "SyntaxError", message: "Unterminated JSX contents (1:36)" },
      triedFix: true,
      choices: ["fix", "undo-step", "retry-from-last-good"],
      ref: heldStepRef(r.id),
    });
    // What the fix left is held back; disk is back at the last good step; the session is where it was.
    expect(git(top, "show", `${r.heldStep}:app/src/A.tsx`)).toBe("export function A() { return <div>; }");
    expect(onDisk("src/A.tsx")).toBe(`${git(top, "show", `${r.head}:app/src/A.tsx`)}\n`);
    expect({ len: session.checkpoints.length, sha: git(top, "rev-parse", session.ref) }).toEqual(before);
    expect(s.heldLeases()).toEqual([]);
  });

  it("a run stopped while its fix runs ends stopped, with no failure card", async () => {
    const s = scheduler();
    let fixing!: () => void;
    const started = new Promise<void>((ok) => (fixing = ok));
    const h = s.submit({
      ...ask("A", async () => {
        throw new Error("boom");
      }),
      fix: async (ctx) => {
        fixing();
        await new Promise((_, fail) => ctx.signal.addEventListener("abort", () => fail(ctx.signal.reason)));
      },
    });
    await started;
    expect(s.stop(h.id)).toBe(true);
    const r = await h.done;
    expect(r.state).toBe("stopped");
    expect(r.failure).toBeUndefined();
  });
});

describe("RunScheduler queue control (#556: pause the queue, edit a queued run)", () => {
  it("pauses the queue: going runs land, queued runs wait until resumed, and the queue listeners hear it", async () => {
    const s = scheduler({ maxRuns: 1 });
    const heard: { queued: string[]; paused: boolean }[] = [];
    s.subscribeQueue((queued, paused) => heard.push({ queued, paused }));
    const hold = gate();
    const a = s.submit({ ...ask("A", fakeWork("A", hold.promise)), id: "run-a" });
    s.submit({ ...ask("B", fakeWork("B")), id: "run-b" });
    await until(() => s.get(a.id)?.state === "running", "the first run");
    expect(s.pause()).toBe(true);
    expect(s.pause()).toBe(false); // already paused
    expect(s.paused).toBe(true);
    expect(heard.at(-1)).toEqual({ queued: ["run-b"], paused: true });
    // A run asked while paused queues even on free files with a free slot... once the slot frees.
    s.submit({ ...ask("C", fakeWork("C")), id: "run-c" });
    hold.open();
    expect((await a.done).state).toBe("landed"); // the going run goes on and lands
    await new Promise((r) => setTimeout(r, 100));
    expect(states(s.list())).toEqual(["landed", "queued", "queued"]);
    expect(s.get("run-b")?.waitingOn).toBeUndefined(); // it waits for the queue, not for a run
    expect(s.resume()).toBe(true);
    expect(s.resume()).toBe(false);
    expect(heard.at(-1)?.paused).toBe(false);
    await until(() => s.list().every((r) => r.state === "landed"), "every run to land");
    expect(session.checkpoints).toHaveLength(4);
  });

  it("a paused queue still grants an MCP client's claim (heartbeat manual)", async () => {
    const s = scheduler();
    s.pause();
    const auto = s.submit({ ...ask("A", fakeWork("A")), id: "run-a" });
    const claim = s.submit({ ...ask("B", () => new Promise(() => {})), id: "run-b", heartbeat: "manual" });
    await until(() => s.get(claim.id)?.state === "running", "the claim");
    expect(s.get(auto.id)?.state).toBe("queued");
    claim.stop();
  });

  it("edits a queued run's prompt and budget before it starts; a started run can't be edited", async () => {
    const s = scheduler({ maxRuns: 1 });
    const hold = gate();
    const a = s.submit({ ...ask("A", fakeWork("A", hold.promise)), id: "run-a" });
    const seen: string[] = [];
    const b = s.submit({
      ...ask("B", async (ctx) => {
        seen.push(ctx.record().prompt);
        return fakeWork("B")(ctx);
      }),
      id: "run-b",
      budget: { tokens: 1 },
    });
    await until(() => s.get(a.id)?.state === "running", "the first run");
    expect(s.edit("run-a", { prompt: "too late" })).toBeUndefined(); // running
    expect(s.edit("run-zz", { prompt: "no such run" })).toBeUndefined();
    expect(() => s.edit("run-b", { prompt: "  " })).toThrow(/prompt/);
    expect(s.edit("run-b", { prompt: "make B quieter", budget: { tokens: 5 } })).toMatchObject({ prompt: "make B quieter", budget: { tokens: 5 } });
    const off = s.edit("run-b", { budget: null });
    expect(off?.prompt).toBe("make B quieter");
    expect(off?.budget).toBeUndefined();
    hold.open();
    const done = await b.done;
    expect(seen).toEqual(["make B quieter"]);
    expect(done.state).toBe("landed"); // its 1-token ceiling was taken off before it started
    expect(s.edit("run-b", { prompt: "after" })).toBeUndefined();
  });
});
