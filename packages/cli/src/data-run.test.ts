// DA-4 as a normal run (master doc › ARCH-Data, E11 Runs, C11 History): the generate run is announced on the event bus
// like an edit run (`run.created` -> `run.cost` -> `run.state`), its written fixtures are one History step with the run's
// label, and a retry sends only the keys that failed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { FakeAgent, loadSession } from "@inspa/core";
import type { DaemonEvent } from "@inspa/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createDataApi, dataRunFailure, dataRunLabel } from "./data-api.js";
import { createEventBus } from "./event-bus.js";
import { createSessionState } from "./session-state.js";

const TYPES = `export interface Invoice { id: string; customer: string; amountCents: number; status: "Paid" | "Overdue" }\n`;
const API = `import type { Invoice } from "./types"; export const list = () => fetch("/api/invoices").then((r) => r.json() as Promise<Invoice[]>);`;
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let root: string;
let server: Server | null = null;
afterEach(async () => {
  delete process.env.INSPA_FAKE_BAD_FIXTURE;
  if (server?.listening) await new Promise<void>((r) => (server!.closeAllConnections(), server!.close(() => r())));
  if (root) rmSync(root, { recursive: true, force: true });
});

async function setUp(agent: () => FakeAgent) {
  root = mkdtempSync(path.join(tmpdir(), "inspa-data-run-"));
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src/types.ts"), TYPES);
  writeFileSync(path.join(root, "src/api.ts"), API);
  writeFileSync(path.join(root, ".gitignore"), ".inspa/\n");
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "init");
  const events = createEventBus();
  const seen: DaemonEvent[] = [];
  events.subscribe((f) => seen.push(f.event));
  const session = createSessionState(root, { resume: false, events });
  const handler = createDataApi({ root, agent, events, session });
  server = http.createServer((req, res) => void handler(req, res).then((done) => done || (res.writeHead(404), res.end())));
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (p: string, body?: unknown) => {
    const res = await fetch(base + p, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever the route answered
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  };
  return { call, seen, session };
}
const until = async (f: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 200; i++) {
    if (await f()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("timed out");
};
const ended = (call: Awaited<ReturnType<typeof setUp>>["call"]) => until(async () => (await call("/api/data/status")).json.run?.state !== "running");

describe("the sample-data run is a normal run", { timeout: 120_000 }, () => {
  it("words: the label and the failure line", () => {
    expect(dataRunLabel(3, false)).toBe("Generated sample data (3 fixtures)");
    expect(dataRunLabel(1, false)).toBe("Generated sample data (1 fixture)");
    expect(dataRunLabel(2, true)).toBe("Updated 2 out-of-date fixtures");
    expect(
      dataRunFailure([
        { key: "GET api.x", state: "data", errors: ["body[0].due missing"] },
        { key: "GET api.y", state: "data", errors: ["expected array"] },
      ]),
    ).toBe("2 fixtures didn't pass: GET /api/x: body[0].due missing; GET /api/y: expected array");
  });

  it("running -> landed on the bus with its cost, and the fixtures are one History step with the run's label", async () => {
    const { call, seen, session } = await setUp(() => new FakeAgent());
    const g = await call("/api/data/generate", { endpoints: ["GET api.invoices"] });
    await ended(call);
    const run = (await call("/api/data/status")).json.run;
    expect(run).toMatchObject({ runId: g.json.runId, state: "done", label: "Generated sample data (1 fixture)", agent: "fake", step: 1, failed: [] });
    const mine = seen.filter((e) => e.type.startsWith("run.") && (e as { runId?: string }).runId === g.json.runId);
    expect(mine.map((e) => (e.type === "run.state" ? `state:${(e as { state: string }).state}` : e.type))).toEqual(["run.created", "run.cost", "state:landed"]);
    expect(mine[0]).toMatchObject({ state: "running", author: { agent: "fake" } });
    expect(mine[2]).toMatchObject({ headline: "Generated sample data (1 fixture)" });
    const saved = await loadSession(root, session.current()!.id);
    expect(saved.checkpoints.at(-1)).toMatchObject({
      kind: "prompt",
      summary: "Generated sample data (1 fixture)",
      runId: g.json.runId,
      author: { agent: "fake" },
      usage: { provider: "fake" },
    });
    expect(session.current()!.cur).toBe(1);
    // The step holds the fixtures: Reset restores main without them.
    expect(git(root, "ls-tree", "-r", "--name-only", saved.checkpoints.at(-1)!.sha)).toContain("inspa/fixtures/data/GET api.invoices.json");
    expect(git(root, "ls-tree", "-r", "--name-only", saved.checkpoints[0]!.sha)).not.toContain("inspa/fixtures");
  });

  it("a fixture that never passes fails the run with its failure line, writes nothing for it, and a retry sends only the failed keys", async () => {
    process.env.INSPA_FAKE_BAD_FIXTURE = "1";
    const stubborn = {
      ...new FakeAgent(),
      name: "stubborn",
      // The retry pass fixes nothing.
      run: async (task: Parameters<FakeAgent["run"]>[0], opts: Parameters<FakeAgent["run"]>[1]) =>
        task.prompt.includes('"pass":2') ? { changedFiles: [], summary: "no change" } : new FakeAgent().run(task, opts),
    };
    const { call, seen, session } = await setUp(() => stubborn as never);
    const g = await call("/api/data/generate", {});
    await ended(call);
    const run = (await call("/api/data/status")).json.run;
    expect(run.failed.map((f: { key: string }) => f.key)).toEqual(["GET api.invoices"]);
    expect(existsSync(path.join(root, "inspa/fixtures/data/GET api.invoices.json"))).toBe(false);
    const states = seen.filter((e) => e.type === "run.state" && (e as { runId: string }).runId === g.json.runId) as Array<{ state: string; message?: string }>;
    expect(states.at(-1)?.state).toBe("failed");
    expect(states.at(-1)?.message).toMatch(/^1 fixture didn't pass: GET \/api\/invoices: /);
    // Nothing was written, so there is no step to undo.
    expect(run.step).toBeUndefined();
    expect(session.current()!.cur).toBe(0);

    // Retry is the same generate, for the failed keys only.
    delete process.env.INSPA_FAKE_BAD_FIXTURE;
    const again = await call("/api/data/generate", { endpoints: run.failed.map((f: { key: string }) => f.key) });
    await until(
      async () => (await call("/api/data/status")).json.run?.runId === again.json.runId && (await call("/api/data/status")).json.run?.state !== "running",
    );
    expect((await call("/api/data/status")).json.run).toMatchObject({ failed: [], written: ["GET api.invoices"], label: "Generated sample data (1 fixture)" });
    expect(existsSync(path.join(root, "inspa/fixtures/data/GET api.invoices.json"))).toBe(true);
  });
});
