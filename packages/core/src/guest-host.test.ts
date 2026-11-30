// Guest runs on the host's files, the host side (#198 part 2): a guest's runs.enqueue through the host's scheduler,
// with the fake agent, credited to the guest, held for the host when the host asked, stopped when the host leaves.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GuestRefusalSchema } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./agent/fake.js";
import { RunScheduler, runRef, type RunWork } from "./agent/scheduler.js";
import type { AgentControls } from "./controls.js";
import { GuestHost, guestTargetFile, type GuestRunTask } from "./guest-host.js";
import { createSession, type Session } from "./session/session.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const app = `export function App() {\n  return (\n    <main>\n      <h1>Invoices</h1>\n      <p>3 invoices due</p>\n    </main>\n  );\n}\n`;
const card = `export function Card() {\n  return (\n    <div className="card">Card</div>\n  );\n}\n`;

let top: string;
let root: string;
let session: Session;
let scheduler: RunScheduler;
let controls: Pick<AgentControls, "locks" | "guests">;
const tasks: GuestRunTask[] = [];

beforeEach(async () => {
  top = mkdtempSync(join(tmpdir(), "inspa-guest-host-"));
  root = join(top, "app");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "App.tsx"), app);
  writeFileSync(join(root, "src", "Card.tsx"), card);
  git(top, "init", "-q", "-b", "main");
  git(top, "add", "-A");
  git(top, "-c", "user.name=Host Person", "-c", "user.email=host@example.com", "commit", "-qm", "init");
  session = await createSession(root, { name: "Shared" });
  scheduler = new RunScheduler({ root, session: () => session });
  controls = { locks: [], guests: { allowRuns: true, approveEachRun: false } };
  tasks.length = 0;
});
afterEach(() => {
  scheduler.close();
  rmSync(top, { recursive: true, force: true });
});

const fake = new FakeAgent();
/** The fake agent on the run's file, in the guest sandbox; held until `hold` resolves (after one step when `stepFirst`). */
function fakeWork(hold?: Promise<void>, stepFirst = false) {
  return (task: GuestRunTask): RunWork => {
    tasks.push(task);
    return async (ctx) => {
      if (stepFirst) {
        writeFileSync(join(ctx.root, task.file), readFileSync(join(ctx.root, task.file), "utf8").replace("Card</div>", "Card, first step</div>"));
        await ctx.commit("first step");
      }
      await hold;
      const r = await fake.run(
        { prompt: task.prompt, sandbox: task.sandbox, context: { target: { file: task.file, line: 3, component: "Card" } } },
        { cwd: ctx.root, signal: ctx.signal, onEvent: () => ctx.heartbeat() },
      );
      return { summary: r.summary, usage: r.usage };
    };
  };
}

function host(work = fakeWork()): GuestHost {
  return new GuestHost({ root, scheduler, controls: () => controls, defaultAgent: "claude", work });
}

const run = (target: string, role: "editor" | "contributor" | "reviewer" = "editor", agent: string | null = "fake") => ({
  from: { person: "Guest Gina", role },
  command: { name: "runs.enqueue", input: { prompt: "make it pop", targets: [target] }, ...(agent ? { agent } : {}) },
});

describe("GuestHost (#198)", () => {
  it("lands a guest's run on an unlocked element as a step credited to the guest and their agent, in the guest sandbox", async () => {
    const h = host();
    const got = h.receive(run("./src/Card.tsx:3"));
    expect(got).toMatchObject({ ok: true, state: "started" });
    if (!got.ok || got.state !== "started") throw new Error("not started");
    expect(got.runs).toHaveLength(1);
    expect(got.runs[0]!.author).toEqual({ person: "Guest Gina", agent: "fake" });
    expect(got.runs[0]!.scope.files).toEqual(["src/Card.tsx"]);
    expect(tasks.map((t) => t.sandbox)).toEqual(["guest"]);

    const done = await new Promise<void>((r) => {
      const id = got.runs[0]!.id;
      const off = scheduler.subscribe((rec) => rec.id === id && rec.state === "landed" && (off(), r()));
    }).then(() => scheduler.get(got.runs[0]!.id)!);
    expect(done.state).toBe("landed");
    expect(session.checkpoints).toHaveLength(2);
    const step = session.checkpoints.at(-1)!;
    expect(step.author).toMatchObject({ person: "Guest Gina", agent: "fake" });
    expect(JSON.stringify(step.author)).not.toContain("Host Person");
  });

  it("credits the host's default agent when the guest named none", () => {
    const got = host().receive(run("src/Card.tsx:3", "editor", null));
    expect(got).toMatchObject({ ok: true, runs: [{ author: { person: "Guest Gina", agent: "claude" } }] });
  });

  it("keeps the guest's marks on the run, numbered in the order sent", () => {
    const env = run("src/Card.tsx:3");
    const got = host().receive({
      ...env,
      command: {
        ...env.command,
        input: {
          ...env.command.input,
          marks: [
            { kind: "note", text: "bigger" },
            { kind: "box", n: 7 },
          ],
        },
      },
    });
    expect(got).toMatchObject({
      ok: true,
      runs: [
        {
          marks: [
            { n: 1, kind: "note", text: "bigger" },
            { n: 7, kind: "box" },
          ],
        },
      ],
    });
  });

  it("refuses a guest's run on a locked element, naming the lock, and starts nothing", () => {
    controls = { ...controls, locks: ["src/App.tsx:5"] };
    const got = host().receive(run("./src/App.tsx:5:7"));
    expect(got).toMatchObject({ ok: false, code: "locked", lock: "src/App.tsx:5" });
    expect(scheduler.list()).toEqual([]);
  });

  it("with approveEachRun, holds the run until the host approves it; a guest's approve is refused", async () => {
    controls = { ...controls, guests: { allowRuns: true, approveEachRun: true } };
    const h = host();
    const got = h.receive(run("src/Card.tsx:3"));
    expect(got).toMatchObject({ ok: true, state: "waiting-for-host", held: { waitingFor: "host", author: { person: "Guest Gina" } } });
    if (!got.ok || got.state !== "waiting-for-host") throw new Error("not held");
    expect(scheduler.list()).toEqual([]); // nothing leased, nothing running
    expect(tasks).toEqual([]);

    const guestApprove = h.receive({ from: { person: "Guest Gina", role: "editor" }, command: { name: "runs.approve", input: { id: got.held.id } } });
    expect(guestApprove).toMatchObject({ ok: false, code: "host-only" });
    expect(h.waiting().map((w) => w.id)).toEqual([got.held.id]);
    expect(scheduler.list()).toEqual([]);

    const approved = h.approve(got.held.id);
    expect(approved).toMatchObject({ ok: true, runs: [{ author: { person: "Guest Gina", agent: "fake" } }] });
    expect(h.waiting()).toEqual([]);
    expect(h.approve(got.held.id)).toEqual({ ok: false, code: "not-found" });
    if (!approved.ok) throw new Error("not approved");
    await until(() => scheduler.get(approved.runs[0]!.id)?.state === "landed", "the approved run to land");
    expect(session.checkpoints.at(-1)!.author).toMatchObject({ person: "Guest Gina" });
  });

  it("a lock the host set while a run waited still wins when the host approves it", () => {
    controls = { ...controls, guests: { allowRuns: true, approveEachRun: true } };
    const h = host();
    const got = h.receive(run("src/Card.tsx:3"));
    if (!got.ok || got.state !== "waiting-for-host") throw new Error("not held");
    controls = { ...controls, locks: ["src/Card.tsx:3"] };
    expect(h.approve(got.held.id)).toMatchObject({ ok: false, code: "locked", lock: "src/Card.tsx:3" });
    expect(scheduler.list()).toEqual([]);
    expect(h.waiting()).toEqual([]);
  });

  it("a rejected held run never starts", () => {
    controls = { ...controls, guests: { allowRuns: true, approveEachRun: true } };
    const h = host();
    const got = h.receive(run("src/Card.tsx:3"));
    if (!got.ok || got.state !== "waiting-for-host") throw new Error("not held");
    expect(h.reject(got.held.id)).toEqual({ ok: true, runs: [] });
    expect(h.approve(got.held.id)).toEqual({ ok: false, code: "not-found" });
    expect(scheduler.list()).toEqual([]);
  });

  it("holds a contributor's run for the host even with approval per run off; refuses their direct edit", () => {
    controls = { ...controls, guests: { allowRuns: true, approveEachRun: false } };
    const h = host();
    const got = h.receive({ ...run("src/Card.tsx:3"), from: { person: "Pat PM", role: "contributor" } });
    expect(got).toMatchObject({ ok: true, state: "waiting-for-host", held: { waitingFor: "host", author: { person: "Pat PM", agent: "fake" } } });
    expect(scheduler.list()).toEqual([]);
    const edit = h.receive({ from: { person: "Pat PM", role: "contributor" }, command: { name: "edit.text", input: { src: "src/Card.tsx:3", text: "x" } } });
    expect(edit).toMatchObject({ ok: false, code: "contributor" });
    expect(GuestRefusalSchema.safeParse(edit).success).toBe(true);
  });

  it("answers bad-envelope and host-left as protocol refusals", () => {
    const h = host();
    const bad = h.receive({ from: { person: "Guest Gina" } });
    expect(bad).toMatchObject({ ok: false, code: "bad-envelope" });
    expect(GuestRefusalSchema.safeParse(bad).success).toBe(true);
    h.hostLeaves();
    const left = h.receive(run("src/Card.tsx:3"));
    expect(left).toMatchObject({ ok: false, code: "host-left" });
    expect(GuestRefusalSchema.safeParse(left).success).toBe(true);
  });

  it("refuses a reviewer's run, a run when guest runs are off, and guest direct edits (for now)", () => {
    const h = host();
    expect(h.receive(run("src/Card.tsx:3", "reviewer"))).toMatchObject({ ok: false, code: "reviewer" });
    controls = { ...controls, guests: { allowRuns: false, approveEachRun: false } };
    expect(h.receive(run("src/Card.tsx:3"))).toMatchObject({ ok: false, code: "runs-off" });
    controls = { ...controls, guests: { allowRuns: true, approveEachRun: false } };
    expect(
      h.receive({ from: { person: "Guest Gina", role: "editor" }, command: { name: "edit.text", input: { src: "src/Card.tsx:3", text: "x" } } }),
    ).toMatchObject({
      ok: false,
      code: "unknown-command",
    });
    expect(scheduler.list()).toEqual([]);
  });

  it("refuses a malformed envelope, a bad run input, a target outside the project and an input too deep to check, without throwing", () => {
    const h = host();
    expect(h.receive(null)).toMatchObject({ ok: false, code: "bad-envelope" });
    expect(h.receive({ from: { person: "a\nb", role: "editor" }, command: { name: "runs.enqueue", input: {} } })).toMatchObject({
      ok: false,
      code: "bad-envelope",
    });
    expect(h.receive({ from: { person: "Gina", role: "editor" }, command: { name: "runs.enqueue", input: { prompt: "p" } } })).toMatchObject({
      ok: false,
      code: "bad-envelope",
    });
    expect(h.receive(run("../outside.tsx:3"))).toMatchObject({ ok: false, code: "bad-location" });
    let deep: unknown = "src/Card.tsx:3";
    for (let i = 0; i < 20; i++) deep = { x: deep };
    expect(
      h.receive({ from: { person: "Gina", role: "editor" }, command: { name: "runs.enqueue", input: { prompt: "p", targets: ["src/Card.tsx:3"], deep } } }),
    ).toMatchObject({
      ok: false,
      code: "bad-envelope",
    });
    expect(scheduler.list()).toEqual([]);
  });

  it("when the host leaves, a running guest run stops and keeps its steps on its ref; held runs are dropped", async () => {
    const hold = new Promise<void>(() => undefined); // never opens: the run is going when the host leaves
    const h = host(fakeWork(hold, true));
    const got = h.receive(run("src/Card.tsx:3"));
    if (!got.ok || got.state !== "started") throw new Error("not started");
    const id = got.runs[0]!.id;
    await until(() => !!scheduler.get(id)?.head, "the guest run's first step");

    controls = { ...controls, guests: { allowRuns: true, approveEachRun: true } };
    const waiting = h.receive(run("src/App.tsx:4"));
    if (!waiting.ok || waiting.state !== "waiting-for-host") throw new Error("not held");

    expect(h.hostLeaves()).toEqual({ stopped: [id], dropped: [waiting.held.id] });
    expect(scheduler.get(id)).toMatchObject({ state: "stopped" });
    expect(h.waiting()).toEqual([]);
    const head = scheduler.get(id)!.head!;
    expect(git(root, "rev-parse", runRef(id))).toBe(head);
    expect(git(root, "show", `${head}:app/src/Card.tsx`)).toContain("Card, first step");
    expect(session.checkpoints).toHaveLength(1); // a stopped run does not land

    // An envelope the relay delivers after the host left starts nothing.
    const runs = scheduler.list().length;
    expect(h.receive(run("src/App.tsx:4"))).toMatchObject({ ok: false, code: "host-left" });
    expect(h.approve(waiting.held.id)).toEqual({ ok: false, code: "not-found" });
    expect(scheduler.list()).toHaveLength(runs);
  });

  it("guestTargetFile resolves spellings of one file to the same lease file", () => {
    expect(guestTargetFile(root, "./src/Card.tsx:3")).toBe("src/Card.tsx");
    expect(guestTargetFile(root, "src/x/../Card.tsx:3:1")).toBe("src/Card.tsx");
    expect(guestTargetFile(root, `${root}/src/Card.tsx:3`)).toBe("src/Card.tsx");
    expect(guestTargetFile(root, "../x.tsx:3")).toBeNull();
    expect(guestTargetFile(root, "not a location")).toBeNull();
  });
});

async function until(cond: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}
