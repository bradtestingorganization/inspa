/**
 * Lanes in the daemon (#144, in #556; scheduler-routes.ts, lane-devserver.ts): Settings' `lanes` turns them on, a run
 * whose file another run holds works in its own worktree with its own dev server and lands after, `runs.runInLane`
 * sends a waiting run to a lane, and closing the daemon leaves no worktree and no dev server behind.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FakeAgent, type RunWork, type StartDevServerOptions } from "@inspa/core";
import { COMMANDS, DaemonEventSchema, runInLaneCommand, type DaemonEvent } from "@inspa/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCHEDULER_ROUTE_PATHS } from "./scheduler-routes.js";
import { startInspaServer, type InspaServer } from "./server.js";
import { createSessionState, type SessionState } from "./session-state.js";

const fakeUi = fileURLToPath(new URL("../test/fixtures/fake-ui/", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Two components in one file, far enough apart that edits to each merge cleanly. */
const BOTH = [
  "export function Top() {",
  '  return <div className="top">Top</div>;',
  "}",
  "",
  "// Between the two components.",
  "// More lines, so git sees two separate changes.",
  "// And one more.",
  "",
  "export function Bottom() {",
  '  return <div className="bottom">Bottom</div>;',
  "}",
  "",
].join("\n");

let root: string;
let server: InspaServer;
let session: SessionState;
let events: DaemonEvent[];
let closed = false;
const devServers: { started: StartDevServerOptions[]; stopped: number[] } = { started: [], stopped: [] };

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "inspa-daemon-lanes-"));
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src", "Both.tsx"), BOTH);
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  session = createSessionState(root, { resume: false, prReader: null });
  closed = false;
  devServers.started = [];
  devServers.stopped = [];
  server = await startInspaServer({
    uiDir: fakeUi,
    appUrl: "http://127.0.0.1:1/",
    port: 0,
    edit: { root, agent: new FakeAgent(), session },
    fileWatch: false,
    // A stand-in dev server per lane: a real HTTP server on the port the scheduler picked.
    laneDevServer: (o) =>
      new Promise((ok) => {
        devServers.started.push(o);
        const srv: Server = createServer((_q, r) => r.end("lane"));
        srv.listen(o.port, "127.0.0.1", () =>
          ok({
            url: `http://127.0.0.1:${o.port}`,
            stop: () =>
              new Promise<void>((done) => {
                devServers.stopped.push(o.port);
                srv.close(() => done());
              }),
          }),
        );
      }),
  });
  events = [];
  server.events.subscribe((frame) => events.push(frame.event));
});

afterEach(async () => {
  if (!closed) await server.close();
  rmSync(root, { recursive: true, force: true });
});

async function send(method: string, p: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(new URL(p, server.url), {
    method,
    headers: { "content-type": "application/json", "x-inspa-token": server.token },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const until = async (check: () => boolean, what: string, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((ok) => setTimeout(ok, 10));
  }
};

/** A run's work that waits for `hold`, then replaces `from` with `to` in src/Both.tsx in its own tree (main or its lane). */
function edit(from: string, to: string, hold?: Promise<void>): RunWork {
  return async (ctx) => {
    await hold;
    const file = path.join(ctx.root, "src", "Both.tsx");
    writeFileSync(file, readFileSync(file, "utf8").replace(from, to));
    return { summary: `${from} → ${to}` };
  };
}

function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((ok) => (open = ok));
  return { promise, open };
}

const author = { kind: "agent" as const, agent: "fake" };
const ask = (id: string, work: RunWork) => ({ id, author, prompt: id, targets: ["src/Both.tsx:2"], scope: { files: ["src/Both.tsx"] }, work });
const onDisk = () => readFileSync(path.join(root, "src", "Both.tsx"), "utf8");
/** The worktrees git knows of, besides the main one. */
const extraWorktrees = () =>
  git(root, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .slice(1);
const listening = (port: number) =>
  new Promise<boolean>((ok) => {
    const s = connect(port, "127.0.0.1");
    s.once("connect", () => {
      s.destroy();
      ok(true);
    });
    s.once("error", () => ok(false));
  });

describe("lanes in the daemon (#144)", () => {
  it("serves runs.runInLane at the path the protocol names, in COMMANDS", () => {
    expect(SCHEDULER_ROUTE_PATHS.runInLane).toBe(runInLaneCommand.path);
    expect(COMMANDS).toContain(runInLaneCommand);
  });

  it("with lanes on in Settings, two runs on one file run at once (the second in a worktree with its own dev server) and both land", async () => {
    const put = await send("PUT", "/api/settings", { lanes: 3 });
    expect(put.status).toBe(200);
    expect((put.json.settings as { lanes?: number }).lanes).toBe(3);
    const { scheduler } = server.runs!;
    const g = gate();
    const a = scheduler.submit(ask("run-a", edit('className="top"', 'className="top bold"', g.promise)));
    const b = scheduler.submit(ask("run-b", edit('className="bottom"', 'className="bottom bold"')));
    // Both at once: the second works in its lane while the first still holds the file.
    await until(() => b.record().state === "running" && devServers.started.length === 1, "the lane run and its dev server");
    expect(a.record().state).toBe("running");
    const lane = path.join(root, ".inspa", "worktrees", "run-b");
    expect(b.record().lane).toBe(lane);
    expect(devServers.started[0]!.cwd).toBe(lane);
    const port = devServers.started[0]!.port;
    expect(await listening(port)).toBe(true);
    g.open();
    const [ra, rb] = await Promise.all([a.done, b.done]);
    expect([ra.state, rb.state]).toEqual(["landed", "landed"]);
    // History has two steps, one per run, and the project has both changes.
    const s = await session.ensure();
    expect(s.checkpoints.length - 1).toBe(2);
    expect(onDisk()).toContain('className="top bold"');
    expect(onDisk()).toContain('className="bottom bold"');
    // The lane is gone, and so is its dev server.
    expect(extraWorktrees()).toEqual([]);
    expect(existsSync(lane)).toBe(false);
    expect(devServers.stopped).toEqual([port]);
    expect(await listening(port)).toBe(false);
    for (const e of events) expect(DaemonEventSchema.safeParse(e).success, JSON.stringify(e)).toBe(true);
    const laneEvents = events.filter((e) => e.type === "run.created" && (e as { runId: string }).runId === "run-b");
    expect(laneEvents).toHaveLength(1);
  });

  it("runs.enqueue on one file with lanes on: the daemon's agent works the second target in its lane, and both land", async () => {
    await send("PUT", "/api/settings", { lanes: 3 });
    const { scheduler } = server.runs!;
    const res = await send("POST", "/api/runs/enqueue", { prompt: "make it bolder", targets: ["src/Both.tsx:2", "src/Both.tsx:10"] });
    expect(res.status).toBe(200);
    const ids = (res.json.runs as { id: string }[]).map((r) => r.id);
    await until(() => ids.every((id) => ["landed", "conflict", "failed", "stopped"].includes(scheduler.get(id)!.state)), "both runs to end");
    const [first, second] = ids.map((id) => scheduler.get(id)!);
    expect([first!.state, second!.state]).toEqual(["landed", "landed"]);
    expect(second!.lane).toBe(path.join(root, ".inspa", "worktrees", second!.id));
    expect((await session.ensure()).checkpoints.length - 1).toBe(2);
    // The lane closes just after its run lands.
    await until(() => extraWorktrees().length === 0, "the lane removed");
  });

  it("with lanes on, conflicting edits end the second run `conflict`: both refs kept, the project with only the first change", async () => {
    await send("PUT", "/api/settings", { lanes: 3 });
    const { scheduler } = server.runs!;
    const g = gate();
    const a = scheduler.submit(ask("run-a", edit('className="top"', 'className="top first"', g.promise)));
    const b = scheduler.submit(ask("run-b", edit('className="top"', 'className="top second"')));
    await until(() => b.record().lane !== "main", "the lane run");
    g.open();
    const [ra, rb] = await Promise.all([a.done, b.done]);
    expect([ra.state, rb.state]).toEqual(["landed", "conflict"]);
    expect(git(root, "rev-parse", "refs/inspa/runs/run-a")).toBe(ra.head);
    expect(git(root, "rev-parse", "refs/inspa/runs/run-b")).toBe(rb.head);
    expect(git(root, "show", `${rb.head}:src/Both.tsx`)).toContain('className="top second"');
    expect(onDisk()).toContain('className="top first"');
    expect(onDisk()).not.toContain("second");
    expect(extraWorktrees()).toEqual([]);
  });

  it("with lanes off (the default), the second run queues; Run in a lane is 409 until lanes are on, then starts it in a lane", async () => {
    const { scheduler } = server.runs!;
    const g = gate();
    const a = scheduler.submit(ask("run-a", edit('className="top"', 'className="top bold"', g.promise)));
    const b = scheduler.submit(ask("run-b", edit('className="bottom"', 'className="bottom bold"')));
    await until(() => a.record().state === "running", "the first run");
    await new Promise((ok) => setTimeout(ok, 50));
    expect([b.record().state, b.record().lane]).toEqual(["queued", "main"]);
    expect(b.record().waitingOn).toMatchObject({ runId: "run-a" });

    const off = await send("POST", "/api/runs/run-in-lane", { id: "run-b" });
    expect(off.status).toBe(409);
    expect(off.json.reason).toBe("no-lane");
    expect((await send("POST", "/api/runs/run-in-lane", { id: "run-zz" })).status).toBe(404);
    expect((await send("POST", "/api/runs/run-in-lane", { id: 5 })).json.reason).toBe("invalid-request");
    expect(b.record().state).toBe("queued");

    expect((await send("PUT", "/api/settings", { lanes: 1 })).status).toBe(200);
    expect((await send("POST", "/api/runs/run-in-lane", { id: "run-a" })).status).toBe(409); // not queued
    const on = await send("POST", "/api/runs/run-in-lane", { id: "run-b" });
    expect(on.status).toBe(200);
    const { run } = runInLaneCommand.response.parse(on.json);
    expect(run).toMatchObject({ id: "run-b", state: "running", lane: path.join(root, ".inspa", "worktrees", "run-b") });
    g.open();
    const [ra, rb] = await Promise.all([a.done, b.done]);
    expect([ra.state, rb.state]).toEqual(["landed", "landed"]);
    expect(extraWorktrees()).toEqual([]);

    // Lanes off again: a bad value is refused and nothing changes; null turns them off.
    expect((await send("PUT", "/api/settings", { lanes: 9 })).status).toBe(400);
    expect(((await send("PUT", "/api/settings", { lanes: null })).json.settings as { lanes?: number }).lanes).toBeUndefined();
  });

  it("closing the daemon stops a working lane run and waits for its worktree and dev server to go, its steps kept", async () => {
    await send("PUT", "/api/settings", { lanes: 3 });
    const { scheduler } = server.runs!;
    const g = gate();
    const a = scheduler.submit(ask("run-a", edit('className="top"', 'className="top bold"', g.promise)));
    const b = scheduler.submit(ask("run-b", edit('className="bottom"', 'className="bottom bold"', g.promise)));
    await until(() => b.record().state === "running" && devServers.started.length === 1, "the lane run");
    const port = devServers.started[0]!.port;
    closed = true;
    await server.close();
    expect((await a.done).state).toBe("stopped");
    expect((await b.done).state).toBe("stopped");
    expect(extraWorktrees()).toEqual([]);
    expect(await listening(port)).toBe(false);
    g.open();
  });
});
