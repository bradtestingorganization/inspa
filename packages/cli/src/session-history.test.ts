// History as a conversation (#879, C11) through the daemon: `GET /api/session/history` over a real session and git,
// reverting one change and then the rest of its turn (each one new step), the `history.entry` event, and drafts.
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as core from "@inspa/core";
import { EventFrameSchema, SessionHistorySchema, type EventFrame, type HistoryEntry, type SessionHistory } from "@inspa/protocol";
import { createEventBus, type EventBus } from "./event-bus.js";
import { publishStepEvents } from "./session-events.js";
import { createSessionState, type SessionState } from "./session-state.js";

const FIXTURE = fileURLToPath(new URL("../../core/test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let dir: string;
let repo: string;
let bus: EventBus;
let state: SessionState;
let frames: Array<{ frame: EventFrame; t: number }>;
let stop: () => void;
let server: Server;
let base: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-session-history-"));
  repo = path.join(dir, "repo");
  await cp(FIXTURE, repo, { recursive: true });
  await writeFile(path.join(repo, ".gitignore"), ".inspa/\n");
  await writeFile(path.join(repo, "row.css"), ".row { background: none; }\n");
  await writeFile(path.join(repo, "amount.css"), ".amount { font-weight: 400; }\n");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  bus = createEventBus();
  frames = [];
  bus.subscribe((f) => frames.push({ frame: f, t: Date.now() }));
  state = createSessionState(repo, { resume: false, events: bus });
  stop = publishStepEvents(bus, repo);
  server = createServer((req, res) => {
    if (!state.handle(req, res)) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  stop();
  await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

const history = async (): Promise<SessionHistory> => SessionHistorySchema.parse(await (await fetch(`${base}/api/session/history`)).json());
const entries = async () => (await history()).days.flatMap((d) => d.entries);
const turnOf = async (id: string) => (await entries()).find((e) => e.id === id)! as Extract<HistoryEntry, { kind: "prompt" }>;
const run = {
  kind: "prompt" as const,
  runId: "run-1",
  prompt: "Make overdue rows impossible to miss",
  component: "InvoiceTable",
  route: "/invoices",
  author: { agent: "fake" },
};

/** A 3-step run: two steps land, the third (a behaviour change) is held and skipped. */
async function threeStepRun(s: core.Session): Promise<void> {
  await writeFile(path.join(repo, "row.css"), ".row { background: var(--danger-soft); }\n");
  await core.checkpoint(s, { ...run, src: "row.css:1:1", summary: "Tinted overdue rows danger-soft" });
  await writeFile(path.join(repo, "amount.css"), ".amount { font-weight: 600; }\n");
  await core.checkpoint(s, { ...run, src: "amount.css:1:1", summary: "Bolded the amount on overdue rows" });
  await core.recordSkippedRun(s, {
    runId: "run-1",
    prompt: run.prompt,
    summary: "Sort overdue invoices first",
    reasons: ["behaviour"],
    files: ["useInvoices.ts"],
    component: "InvoiceTable",
    route: "/invoices",
  });
}

describe("History as a conversation (#879)", () => {
  it("lists the run as one turn: 2 landed changes and 1 skipped with Run it now", async () => {
    expect(await history()).toEqual({ session: null, cur: 0, days: [], counts: { entries: 0, changes: 0 } });
    await threeStepRun(await state.ensure());
    const h = await history();
    expect(h.counts).toEqual({ entries: 1, changes: 2 });
    const turn = await turnOf("rrun-1");
    expect(turn).toMatchObject({ kind: "prompt", prompt: run.prompt, agent: "fake", steps: [1, 2], here: true });
    expect(turn.changes.map((c) => [c.step, c.status, c.file ?? null])).toEqual([
      [1, "landed", "row.css"],
      [2, "landed", "amount.css"],
      [undefined, "skipped", "useInvoices.ts"],
    ]);
    expect(turn.changes[2]!.rerun).toEqual({ prompt: run.prompt, component: "InvoiceTable", route: "/invoices" });
    // The step list carries what the turns are built from.
    const steps = ((await (await fetch(`${base}/api/session`)).json()) as { session: { steps: Array<{ runId?: string }> } }).session.steps;
    expect(steps.map((x) => x.runId ?? null)).toEqual([null, "run-1", "run-1"]);
  });

  it("reverts one change, then the turn: each adds exactly one step, and the files hold the reverted values", async () => {
    await threeStepRun(await state.ensure());
    const css = (f: string) => readFile(path.join(repo, f), "utf8");

    // Revert one change.
    expect((await state.act("revert", { n: 1 })).status).toBe(200);
    expect(state.current()!.checkpoints.length - 1).toBe(3);
    expect(await css("row.css")).toBe(".row { background: none; }\n");
    expect(await css("amount.css")).toBe(".amount { font-weight: 600; }\n");
    let turn = await turnOf("rrun-1");
    expect(turn.changes.map((c) => c.status)).toEqual(["reverted", "landed", "skipped"]);
    expect(turn.changes[0]!.revertedBy).toBe(3);

    // Revert the turn: only what is left of it.
    const left = core.turnRevertSteps(turn, (await history()).cur);
    expect(left).toEqual([2]);
    expect((await state.act("revert", { steps: left })).status).toBe(200);
    expect(state.current()!.checkpoints.length - 1).toBe(4);
    expect(await css("amount.css")).toBe(".amount { font-weight: 400; }\n");
    expect(await css("row.css")).toBe(".row { background: none; }\n");
    turn = await turnOf("rrun-1");
    expect(turn.changes.map((c) => c.status)).toEqual(["reverted", "reverted", "skipped"]);
    expect(core.turnRevertSteps(turn, 4)).toEqual([]);
    // History was never rewritten: the run's steps are still there, and each revert is its own entry.
    expect((await entries()).map((e) => e.kind)).toEqual(["direct", "direct", "prompt"]);
  });

  it("dropping an earlier step keeps a revert pointing at the change it took back", async () => {
    await threeStepRun(await state.ensure());
    expect((await state.act("revert", { n: 2 })).status).toBe(200);
    expect((await state.act("drop", { n: 1 })).status).toBe(200);
    expect(state.current()!.checkpoints[2]!.reverts).toEqual([1]);
    const turn = await turnOf("rrun-1");
    expect(turn.changes.map((c) => [c.step ?? null, c.status])).toEqual([
      [1, "reverted"],
      [null, "skipped"],
    ]);
  });

  it("sends history.entry within 1 s of a run's step landing, and when a change is skipped", async () => {
    const s = await state.ensure();
    await writeFile(path.join(repo, "row.css"), ".row { background: var(--danger-soft); }\n");
    const landed = Date.now();
    await core.checkpoint(s, { ...run, src: "row.css:1:1", summary: "Tinted overdue rows danger-soft" });
    const first = await waitFor(() => frames.find((f) => f.frame.kind === "event" && f.frame.event.type === "history.entry"));
    expect(first.t - landed).toBeLessThan(1000);
    expect(EventFrameSchema.safeParse(first.frame).success).toBe(true);
    const e1 = (first.frame as Extract<EventFrame, { kind: "event" }>).event;
    expect(e1).toMatchObject({
      type: "history.entry",
      sessionId: s.id,
      entry: { id: "rrun-1", kind: "prompt", steps: [1] },
      counts: { entries: 1, changes: 1 },
    });

    await core.recordSkippedRun(s, { runId: "run-1", prompt: run.prompt, reasons: ["behaviour"], files: ["useInvoices.ts"] });
    const second = await waitFor(() => frames.filter((f) => f.frame.kind === "event" && f.frame.event.type === "history.entry")[1]);
    expect((second.frame as Extract<EventFrame, { kind: "event" }>).event).toMatchObject({
      entry: { id: "rrun-1", changes: [{ status: "landed" }, { status: "skipped" }] },
    });
  });

  it("a draft canvas's entries carry no file paths", async () => {
    const s = await state.ensure();
    const draft = path.join(repo, core.DRAFTS_PATH, "pricing");
    await mkdir(draft, { recursive: true });
    await writeFile(path.join(draft, "A.tsx"), "export const A = () => <h1>Pricing</h1>;\n");
    const src = `${core.DRAFTS_PATH}/pricing/A.tsx:1:24`;
    await core.checkpoint(s, { ...run, src, component: "A", summary: `Made the title louder in ${core.DRAFTS_PATH}/pricing/A.tsx` });
    await core.recordSkippedRun(s, { runId: "run-1", prompt: run.prompt, reasons: ["behaviour"], files: [`${core.DRAFTS_PATH}/pricing/A.tsx`], src });
    const text = JSON.stringify(await history());
    expect(text).not.toMatch(/\.(tsx?|jsx?|css)\b/);
    expect(text).not.toContain(core.DRAFTS_PATH);
    const turn = await turnOf("rrun-1");
    expect(turn.changes.map((c) => c.status)).toEqual(["landed", "skipped"]);
    expect(turn.changes[0]!.title).toBe("Made the title louder in");
  });
});

async function waitFor<T>(get: () => T | undefined, ms = 2000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
