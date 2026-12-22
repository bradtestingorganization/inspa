// Lanes (#144, in #556): a run whose files are under another run's lease works in its own worktree and lands after.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StartDevServerOptions } from "../devserver.js";
import { createSession, type Session } from "../session/session.js";
import { FakeAgent } from "./fake.js";
import { cleanupLanes, RunScheduler, runRef, type RunSchedulerOptions, type RunWork } from "./scheduler.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Two components in one file, far enough apart that edits to each merge cleanly. */
const BOTH = [
  "export function Top() {",
  "  return (",
  '    <div className="top">Top</div>',
  "  );",
  "}",
  "",
  "// Between the two components.",
  "// More lines, so git sees two separate changes.",
  "// And one more.",
  "",
  "export function Bottom() {",
  "  return (",
  '    <div className="bottom">Bottom</div>',
  "  );",
  "}",
  "",
].join("\n");

let top: string;
let root: string;
let session: Session;
const schedulers: RunScheduler[] = [];

beforeEach(async () => {
  top = mkdtempSync(join(tmpdir(), "inspa-lanes-"));
  root = join(top, "app");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(root, "node_modules", "dep", "index.js"), "module.exports = 1;\n");
  writeFileSync(join(top, ".gitignore"), "node_modules/\n");
  writeFileSync(join(root, "src", "Both.tsx"), BOTH);
  git(top, "init", "-q", "-b", "main");
  git(top, "add", "-A");
  git(top, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  session = await createSession(root, { name: "Lanes" });
});
afterEach(async () => {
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
/** The fake agent on `src/Both.tsx` at `line`, as option `variant` (its own marker), held until `hold` resolves. */
function fakeWork(line: number, variant: number, hold?: Promise<void>, seen?: (root: string) => void): RunWork {
  return async (ctx) => {
    seen?.(ctx.root);
    await hold;
    const r = await fake.run(
      { prompt: "make it pop", variant, context: { target: { file: "src/Both.tsx", line, component: line < 6 ? "Top" : "Bottom" } } },
      { cwd: ctx.root, signal: ctx.signal, onEvent: () => ctx.heartbeat() },
    );
    return { summary: r.summary, usage: r.usage };
  };
}

const ask = (line: number, work: RunWork) => ({
  author: { agent: "fake" },
  prompt: `make line ${line} pop`,
  targets: [`src/Both.tsx:${line}`],
  scope: { files: ["src/Both.tsx"] },
  work,
});

const onDisk = () => readFileSync(join(root, "src", "Both.tsx"), "utf8");
const onSession = () => git(top, "show", `${session.ref}:app/src/Both.tsx`);
const lanes = () => join(root, ".inspa", "worktrees");
/** The worktrees git knows of, besides the main one. */
const extraWorktrees = () =>
  git(top, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .slice(1);

/** A stand-in dev server: a real HTTP server on the port it is given. */
function fakeDevServers(): { start: (o: StartDevServerOptions) => Promise<{ url: string; stop: () => Promise<void> }>; started: StartDevServerOptions[] } {
  const started: StartDevServerOptions[] = [];
  return {
    started,
    start: (o) =>
      new Promise((ok) => {
        started.push(o);
        const srv: Server = createServer((_q, r) => r.end("lane"));
        srv.listen(o.port, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${o.port}`, stop: () => new Promise<void>((done) => srv.close(() => done())) }));
      }),
  };
}

const listening = (port: number) =>
  new Promise<boolean>((ok) => {
    const s = connect(port, "127.0.0.1");
    s.once("connect", () => {
      s.destroy();
      ok(true);
    });
    s.once("error", () => ok(false));
  });

describe("RunScheduler lanes (#144)", () => {
  it("runs an overlapping run at once in its own worktree, and both land: two steps, both changes on disk", async () => {
    const dev = fakeDevServers();
    const s = scheduler({ lanes: { startDevServer: dev.start } });
    const g1 = gate();
    const g2 = gate();
    let laneRoot = "";
    const first = s.submit(ask(3, fakeWork(3, 0, g1.promise)));
    const second = s.submit(
      ask(
        13,
        fakeWork(13, 1, g2.promise, (r) => (laneRoot = r)),
      ),
    );
    await until(() => s.list().every((r) => r.state === "running") && !!laneRoot, "both runs running");

    // Both go at once; the second in its lane, which shares the package store and has its own dev server.
    const lane = join(lanes(), second.id);
    expect(first.record().lane).toBe("main");
    expect(second.record().lane).toBe(lane);
    expect(laneRoot).toBe(join(lane, "app"));
    expect(lstatSync(join(laneRoot, "node_modules")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(laneRoot, "node_modules", "dep", "index.js"), "utf8")).toContain("module.exports");
    expect(git(laneRoot, "rev-parse", "HEAD")).toBe(session.checkpoints[0]!.sha);
    expect(dev.started).toHaveLength(1);
    expect(dev.started[0]!.cwd).toBe(laneRoot);
    const port = dev.started[0]!.port;
    expect(await listening(port)).toBe(true);
    // The main tree's status never shows the lane.
    expect(git(top, "status", "--porcelain")).toBe("");

    // The lane run finishes first, and waits for the holder's lease to land.
    g2.open();
    await until(() => !!second.record().head && !!second.record().waitingOn, "the lane run's step");
    expect(second.record().state).toBe("running");
    // Done working, waiting to land: still `running` (the master doc's states), saying whose lease it waits for.
    expect(second.record().waitingOn).toEqual({ runId: first.id, holder: "fake", scope: "Both.tsx" });
    expect(onDisk()).toBe(BOTH); // its change is only in its lane so far
    g1.open();
    const [a, b] = await Promise.all([first.done, second.done]);
    expect([a.state, b.state]).toEqual(["landed", "landed"]);
    expect(b.landed?.how).toBe("merge");
    expect(b.waitingOn).toBeUndefined();
    expect(session.checkpoints).toHaveLength(3); // two steps after the start
    const landed = onSession();
    expect(landed).toMatch(/data-inspa-edit="a"[^>]*className="top"/);
    expect(landed).toMatch(/data-inspa-edit="b"[^>]*className="bottom"/);
    expect(onDisk().trim()).toBe(landed);
    expect(git(top, "rev-parse", runRef(b.id))).toBe(b.head);

    // Lane gone, dev server stopped, nothing left over; the shared package store is still there.
    expect(existsSync(lane)).toBe(false);
    expect(existsSync(join(root, "node_modules", "dep", "index.js"))).toBe(true);
    expect(extraWorktrees()).toEqual([]);
    expect(await listening(port)).toBe(false);
    expect(s.heldLeases()).toEqual([]);
  });

  it("ends a conflicting lane run `conflict`, both heads kept on their refs, the main tree with only the first change", async () => {
    const s = scheduler({ lanes: {} });
    const g1 = gate();
    const first = s.submit(ask(3, fakeWork(3, 0, g1.promise)));
    const second = s.submit(ask(3, fakeWork(3, 1)));
    await until(() => !!second.record().head, "the lane run's step");
    expect(second.record().lane).not.toBe("main");
    g1.open();
    const [a, b] = await Promise.all([first.done, second.done]);
    expect([a.state, b.state]).toEqual(["landed", "conflict"]);
    expect(b.conflict?.files).toEqual(["src/Both.tsx"]);
    expect(b.merge?.ours.runId).toBe(b.id);
    // Both versions kept: the session's on the session ref, the lane run's on its run ref.
    expect(git(top, "rev-parse", session.ref)).toBe(a.landed?.sha);
    expect(git(top, "rev-parse", runRef(a.id))).toBe(a.head);
    expect(git(top, "rev-parse", runRef(b.id))).toBe(b.head);
    expect(git(top, "show", `${b.head}:app/src/Both.tsx`)).toMatch(/data-inspa-edit="b"[^>]*className="top"/);
    expect(session.checkpoints).toHaveLength(2);
    expect(onDisk()).toMatch(/data-inspa-edit="a"[^>]*className="top"/);
    expect(onDisk()).not.toContain('data-inspa-edit="b"');
    expect(extraWorktrees()).toEqual([]);
  });

  it("never writes a landing lane over a hand edit made in the project since: it ends `conflict`", async () => {
    const s = scheduler({ lanes: {} });
    const g1 = gate();
    const first = s.submit(ask(3, fakeWork(3, 0, g1.promise)));
    const second = s.submit(ask(13, fakeWork(13, 1)));
    await until(() => !!second.record().head, "the lane run's step");
    // Someone edits the file by hand right after the holder lands, before the lane lands.
    s.subscribe((r) => {
      if (r.id === first.id && r.state === "landed") writeFileSync(join(root, "src", "Both.tsx"), `${onDisk()}// by hand\n`);
    });
    g1.open();
    const [a, b] = await Promise.all([first.done, second.done]);
    expect([a.state, b.state]).toEqual(["landed", "conflict"]);
    expect(onDisk()).toContain("// by hand");
    expect(onDisk()).not.toContain('data-inspa-edit="b"');
    expect(git(top, "rev-parse", runRef(b.id))).toBe(b.head);
    expect(session.checkpoints).toHaveLength(2);
    expect(extraWorktrees()).toEqual([]);
  });

  it("queues an overlapping run when lanes are not allowed (as #13)", async () => {
    const s = scheduler();
    const g1 = gate();
    const first = s.submit(ask(3, fakeWork(3, 0, g1.promise)));
    const second = s.submit(ask(13, fakeWork(13, 1)));
    await until(() => first.record().state === "running", "the first run");
    await new Promise((r) => setTimeout(r, 50));
    expect(second.record().state).toBe("queued");
    expect(second.record().lane).toBe("main");
    expect(existsSync(lanes())).toBe(false);
    g1.open();
    const [a, b] = await Promise.all([first.done, second.done]);
    expect([a.state, b.state, b.lane]).toEqual(["landed", "landed", "main"]);
    expect(b.landed?.how).toBe("fast-forward");
  });

  it("opens at most `max` lanes: the next overlapping run queues until one closes", async () => {
    const s = scheduler({ lanes: { max: 1 } });
    const g1 = gate();
    const g2 = gate();
    const first = s.submit(ask(3, fakeWork(3, 0, g1.promise)));
    const second = s.submit(ask(13, fakeWork(13, 1, g2.promise)));
    const third = s.submit({ ...ask(13, fakeWork(13, 2)), scope: { files: ["src/Both.tsx"] } });
    await until(() => second.record().state === "running", "the lane run");
    await new Promise((r) => setTimeout(r, 50));
    expect(second.record().lane).not.toBe("main");
    expect(third.record().state).toBe("queued");
    g1.open();
    g2.open();
    const done = await Promise.all([first.done, second.done, third.done]);
    expect(done.map((r) => r.state)).toEqual(["landed", "landed", "landed"]);
    expect(extraWorktrees()).toEqual([]);
  });

  it("reads a `max` function each time: lanes turned on while a run waits apply to the next run, and Run in a lane starts the waiting one", async () => {
    let max = 0;
    const s = scheduler({ lanes: { max: () => max } });
    const g1 = gate();
    const first = s.submit(ask(3, fakeWork(3, 0, g1.promise)));
    const second = s.submit(ask(13, fakeWork(13, 1)));
    await until(() => first.record().state === "running", "the first run");
    expect(second.record().state).toBe("queued");
    expect(second.record().waitingOn?.runId).toBe(first.id);
    // Lanes off: Run in a lane changes nothing.
    expect(s.runInLane(second.id)).toBe(false);
    expect(second.record().state).toBe("queued");
    max = 1;
    expect(s.runInLane(first.id)).toBe(false); // not queued
    expect(s.runInLane("no-such-run")).toBe(false);
    expect(s.runInLane(second.id)).toBe(true);
    expect(second.record().state).toBe("running");
    expect(second.record().lane).toBe(join(lanes(), second.id));
    g1.open();
    const [ra, rb] = await Promise.all([first.done, second.done]);
    expect([ra.state, rb.state]).toEqual(["landed", "landed"]);
    expect(onSession()).toContain('data-inspa-edit="b"');
    expect(extraWorktrees()).toEqual([]);
  });

  it("a `max` function that throws opens no lane: the overlapping run queues", async () => {
    const s = scheduler({
      lanes: {
        max: () => {
          throw new Error("settings unreadable");
        },
      },
    });
    const g1 = gate();
    const first = s.submit(ask(3, fakeWork(3, 0, g1.promise)));
    const second = s.submit(ask(13, fakeWork(13, 1)));
    await until(() => first.record().state === "running", "the first run");
    await new Promise((r) => setTimeout(r, 50));
    expect([second.record().state, second.record().lane]).toEqual(["queued", "main"]);
    g1.open();
    await Promise.all([first.done, second.done]);
  });

  it("removes a lane a crash left behind when the next scheduler starts, keeping its commits", async () => {
    const dir = join(lanes(), "crashed-run");
    mkdirSync(lanes(), { recursive: true });
    writeFileSync(join(root, ".inspa", ".gitignore"), "*\n");
    git(top, "worktree", "add", "--detach", "--quiet", dir, "HEAD");
    writeFileSync(`${dir}.lane`, "crashed-run\n");
    symlinkSync(join(root, "node_modules"), join(dir, "app", "node_modules"), "junction");
    const kept = git(top, "rev-parse", "HEAD");
    git(top, "update-ref", runRef("crashed-run"), kept);
    // Not a lane: another feature's worktree stays.
    const other = join(lanes(), "compare-base");
    git(top, "worktree", "add", "--detach", "--quiet", other, "HEAD");

    expect(await cleanupLanes(root)).toEqual(["crashed-run"]);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(`${dir}.lane`)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(git(top, "rev-parse", runRef("crashed-run"))).toBe(kept);
    expect(existsSync(join(root, "node_modules", "dep", "index.js"))).toBe(true); // the shared store survives
    git(top, "worktree", "remove", "--force", other);

    // A scheduler with lanes sweeps on start.
    git(top, "worktree", "add", "--detach", "--quiet", dir, "HEAD");
    writeFileSync(`${dir}.lane`, "crashed-run\n");
    scheduler({ lanes: {} });
    await until(() => !existsSync(dir) && !extraWorktrees().length, "the crashed lane removed");
    expect(extraWorktrees()).toEqual([]);
  });

  it("a lane run stopped while working leaves no worktree, its steps kept on its ref", async () => {
    const s = scheduler({ lanes: {} });
    const g1 = gate();
    const g2 = gate();
    const first = s.submit(ask(3, fakeWork(3, 0, g1.promise)));
    const second = s.submit(
      ask(13, async (ctx) => {
        await fakeWork(13, 1)(ctx);
        await ctx.commit("step 1");
        await g2.promise;
      }),
    );
    await until(() => !!second.record().head, "the lane run's step");
    second.stop();
    const b = await second.done;
    expect(b.state).toBe("stopped");
    expect(git(top, "rev-parse", runRef(b.id))).toBe(b.head);
    expect(extraWorktrees()).toEqual([]);
    g1.open();
    expect((await first.done).state).toBe("landed");
    expect(onDisk()).not.toContain('data-inspa-edit="b"');
  });
});
