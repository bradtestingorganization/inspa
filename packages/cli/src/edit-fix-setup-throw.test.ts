// RN-10 `fix` (#443): an edit from a held step whose setup throws before its stream starts (here core's runEdit throws
// for it) must not leave the failure card parked in the desk's "fixing" with no pick possible. The card comes back on
// the event socket with its whole detail, the held step is kept, and undo-step can still be picked on it.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAdapter } from "@inspa/core";
import { RunEventSchema, type DaemonEvent } from "@inspa/protocol";
import { createEditApi } from "./edit-api.js";
import { createEventBus } from "./event-bus.js";

const SETUP_ERROR = "The held step could not be read";

vi.mock("@inspa/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@inspa/core")>();
  return {
    ...core,
    runEdit: (opts: Parameters<typeof core.runEdit>[0]) => {
      if (opts.fromHeldStep) throw new Error(SETUP_ERROR);
      return core.runEdit(opts);
    },
  };
});

const TABLE = `export function InvoiceTable() {
  return (
    <table className="invoice-table">
      <tbody />
    </table>
  );
}
`;
const REL = "src/InvoiceTable.tsx";
const TABLE_EL = { src: `${REL}:3:5`, component: "InvoiceTable", tag: "table" };
const BROKEN = TABLE.replace('className="invoice-table"', "className={broken.");

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let seen: DaemonEvent[];
let calls: number;
let stop: () => void;

const post = (p: string, body: unknown) =>
  fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function until<T>(get: () => T | undefined, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

const heldRefs = () => git(repo, "for-each-ref", "--format=%(refname)", "refs/inspa/held-steps/").split("\n").filter(Boolean);

/** An agent whose step writes broken code, then fails: the run's step is held back with a failure card. */
const breaking: AgentAdapter = {
  name: "breaking",
  async run(_task, opts) {
    calls++;
    await opts.beforeWrite?.(REL);
    await writeFile(path.join(repo, REL), BROKEN);
    await opts.afterWrite?.(REL);
    opts.onEvent?.({ type: "file-changed", message: `Edited ${REL}`, file: REL });
    await new Promise((r) => setTimeout(r, 60));
    throw new Error("TypeError: broken is not defined");
  },
};

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-fix-setup-"));
  repo = path.join(dir, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  await writeFile(path.join(repo, REL), TABLE);
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  const events = createEventBus();
  seen = [];
  calls = 0;
  stop = events.subscribe((f) => void seen.push(f.event));
  const handle = createEditApi({ root: repo, agent: () => breaking, events });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    try {
      const handled = handle(req, res, url.pathname);
      if (!handled) res.writeHead(404).end();
    } catch {
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  stop();
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("RN-10 fix whose setup throws (#443)", () => {
  it("brings the failure card back with the setup's error; undo-step can still be picked and drops the held step", async () => {
    await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" });
    const failed = await until(() => seen.find((e) => e.type === "run.state" && e.state === "failed"));
    if (failed.type !== "run.state" || !failed.failure) throw new Error("no failure card");
    const runId = failed.runId;
    const ref = `refs/inspa/held-steps/${runId}`;
    expect(heldRefs()).toEqual([ref]);
    expect(calls).toBe(1);

    expect((await post("/api/runs/resolve", { kind: "failure", runId, choice: "fix" })).status).toBe(200);
    const cardsBefore = seen.filter((e) => e.type === "run.state" && e.state === "failed" && e.runId === runId).length;

    // The edit from the held step throws in its setup: no agent runs, nothing is written. The handler's own answer to
    // the throw is not what this checks; the request may end in an error status or a dropped connection.
    await post("/api/edit", { selection: TABLE_EL, prompt: "fix it", fromHeldStep: runId }).catch(() => undefined);

    const back = await until(() => {
      const cards = seen.filter((e) => e.type === "run.state" && e.state === "failed" && e.runId === runId);
      return cards.length > cardsBefore ? cards.at(-1) : undefined;
    });
    expect(RunEventSchema.safeParse(back).success).toBe(true);
    if (back.type !== "run.state") throw new Error("not a run.state");
    expect(back.failure).toEqual(failed.failure);
    expect(back.message).toBe(SETUP_ERROR);
    expect(calls).toBe(1);
    expect(heldRefs()).toEqual([ref]);
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(TABLE);

    // The card that came back takes a pick: undo-step drops the held step, and the fix pick with it.
    const undo = await post("/api/runs/resolve", { kind: "failure", runId, choice: "undo-step" });
    expect(undo.status).toBe(200);
    await until(() => (heldRefs().length === 0 ? true : undefined));
    const late = await post("/api/edit", { selection: TABLE_EL, prompt: "fix it", fromHeldStep: runId });
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ reason: "not-fixed" });
    expect(calls).toBe(1);
  });
});
