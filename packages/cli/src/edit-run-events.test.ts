// run.* on the event socket (#12): `POST /api/edit` with the fake agent, a real design session and real git, and the
// daemon's event bus. Each edit's stream is published as #314's run events (core `editRunEvents`): `run.created`,
// `run.progress`, then `run.state` (`landed`, or `waiting` when ask first holds it), all with the edit's job id, and a
// landed run's `step.added` comes before its `run.state`.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, writeAgentControls } from "@inspa/core";
import { DaemonEventSchema, RunEventSchema, type DaemonEvent } from "@inspa/protocol";
import { createEditApi } from "./edit-api.js";
import { createEventBus, type EventBus } from "./event-bus.js";
import { publishStepEvents } from "./session-events.js";
import { createSessionState, type SessionState } from "./session-state.js";

const TABLE = `import React from "react";

export function InvoiceTable({ invoices }: { invoices: Array<{ id: string; customer: string }> }) {
  return (
    <table className="invoice-table">
      <tbody>
        {invoices.map((inv) => (
          <tr key={inv.id} className="row">
            <td>{inv.customer}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
`;
const REL = "src/InvoiceTable.tsx";
const ROW = { src: `${REL}:8:11`, component: "InvoiceTable", tag: "tr" };
const TABLE_EL = { src: `${REL}:5:5`, component: "InvoiceTable", tag: "table" };

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let server: Server;
let base: string;
let state: SessionState;
let events: EventBus;
let seen: DaemonEvent[];
let stops: Array<() => void>;

const post = (p: string, body: unknown, accept?: string) =>
  fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json", ...(accept ? { accept } : {}) }, body: JSON.stringify(body) });
const runEvents = (runId: string) => seen.filter((e) => e.type.startsWith("run.") && (e as { runId: string }).runId === runId);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-edit-run-events-"));
  repo = path.join(dir, "repo");
  await mkdir(path.join(repo, "src"), { recursive: true });
  await writeFile(path.join(repo, REL), TABLE);
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  writeAgentControls(repo, { visualOnly: true, approval: { maxFiles: 5 } });
  events = createEventBus();
  seen = [];
  // #879: `history.entry` follows every step.added asynchronously; session-history.test.ts covers it.
  stops = [
    events.subscribe((f) => {
      if (f.event.type !== "history.entry") seen.push(f.event);
    }),
    publishStepEvents(events, repo),
  ];
  state = createSessionState(repo, { resume: false, events });
  const agent = new FakeAgent();
  const handle = createEditApi({ root: repo, agent: () => agent, session: state, events });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname) && !state.handle(req, res)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  for (const stop of stops) stop();
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("run.* events from the edit stream (#12)", () => {
  it("a landed edit is run.created, run.progress, then run.state landed, after its step.added", async () => {
    const res = await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; jobId: string; files: string[] };
    expect(body).toMatchObject({ ok: true, files: [REL] });

    const run = runEvents(body.jobId);
    // Every one is a run event as #314 describes it, and a daemon event the socket sends.
    for (const e of run) {
      expect(RunEventSchema.safeParse(e).success).toBe(true);
      expect(DaemonEventSchema.safeParse(e).success).toBe(true);
    }
    expect(run[0]).toMatchObject({ type: "run.created", runId: body.jobId, prompt: "tint the table", state: "running", targets: [TABLE_EL.src] });
    expect(run.some((e) => e.type === "run.progress")).toBe(true);
    expect(run.at(-1)).toMatchObject({ type: "run.state", runId: body.jobId, state: "landed" });
    expect(run.filter((e) => e.type === "run.created")).toHaveLength(1);
    expect(run.filter((e) => e.type === "run.state")).toHaveLength(1);

    // The step the run landed is on the socket before the run says it landed.
    const added = seen.findIndex((e) => e.type === "step.added" && e.step.kind === "prompt");
    expect(added).toBeGreaterThanOrEqual(0);
    expect(added).toBeLessThan(seen.indexOf(run.at(-1)!));
  });

  it("the streamed answer (NDJSON) publishes the same run, with the stream's job id", async () => {
    const res = await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" }, "application/x-ndjson");
    expect(res.status).toBe(200);
    const lines = (await res.text())
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { type: string; jobId?: string });
    const jobId = lines.find((l) => l.type === "started")?.jobId;
    expect(jobId).toBeTruthy();
    const run = runEvents(jobId!);
    expect(run[0]?.type).toBe("run.created");
    expect(run.at(-1)).toMatchObject({ type: "run.state", state: "landed" });
  });

  it("an edit held by ask first ends as run.state waiting with what it needs approval for", async () => {
    const res = await post("/api/edit", { selection: ROW, prompt: "overdue rows first fake:sort" });
    const body = (await res.json()) as { ok: boolean; jobId: string; needsApproval?: { reasons: string[] } };
    expect(body).toMatchObject({ ok: true, needsApproval: { reasons: ["behaviour"] } });
    const run = runEvents(body.jobId);
    expect(run[0]?.type).toBe("run.created");
    expect(run.at(-1)).toMatchObject({ type: "run.state", state: "waiting", needsApproval: { id: body.jobId, reasons: ["behaviour"] } });

    // Approved, the same run lands, after the step it lands as.
    const approved = await post("/api/runs/approve", { id: body.jobId });
    expect(approved.status).toBe(200);
    const after = runEvents(body.jobId);
    expect(after.at(-1)).toMatchObject({ type: "run.state", state: "landed" });
    expect(RunEventSchema.safeParse(after.at(-1)).success).toBe(true);
    const addedAt = seen.findLastIndex((e) => e.type === "step.added");
    expect(addedAt).toBeLessThan(seen.indexOf(after.at(-1)!));
  });

  it("a held edit that is rejected is run.state stopped, and nothing else is said of it", async () => {
    const res = await post("/api/edit", { selection: ROW, prompt: "overdue rows first fake:sort" });
    const body = (await res.json()) as { jobId: string };
    const rejected = await post("/api/runs/reject", { id: body.jobId });
    expect(rejected.status).toBe(200);
    expect(runEvents(body.jobId).at(-1)).toMatchObject({ type: "run.state", state: "stopped", message: "Rejected: it did not land." });
    // A refused approval (no such run) publishes nothing.
    const before = seen.length;
    expect((await post("/api/runs/approve", { id: body.jobId })).status).toBe(404);
    expect(seen.length).toBe(before);
  });
});
