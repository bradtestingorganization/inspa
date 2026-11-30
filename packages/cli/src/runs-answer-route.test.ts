// The run desk's routes as the documented commands (#443, protocol `runs.answer` and `runs.resolve`): a fake agent run
// asks the designer (RN-6) through the edit runner's `ask`, waits for `POST /api/runs/answer`, then lands. The routes
// refuse what the command schemas refuse (a blank answer, an unknown choice) with 400 before touching any run. A run whose
// step failed is held back (RN-10): its failure card takes one pick; a run with no card answers 409 `not-failed`.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent, type AgentAdapter } from "@inspa/core";
import { answerRunCommand, askRunCommand, RunEventSchema, resolveRunCommand, runQuestionsCommand, type DaemonEvent } from "@inspa/protocol";
import { createEditApi } from "./edit-api.js";
import { createEventBus } from "./event-bus.js";
import { RunDesk } from "./runs-desk.js";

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

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** The fake agent, but it asks the designer first and writes the answer into its prompt. */
function askingAgent(): AgentAdapter & { answers: string[] } {
  const fake = new FakeAgent();
  const answers: string[] = [];
  return {
    name: fake.name,
    answers,
    async run(task, opts) {
      const answer = await opts.ask!({ text: "Every tab, or only All?", quickAnswers: ["Every tab", "Only All"], target: TABLE_EL.src });
      answers.push(answer);
      return fake.run(task, opts);
    },
  };
}

/** The fake agent, but it asks the way MCP `ask_designer` does: `POST /api/runs/ask`, naming no run. */
function mcpAskingAgent(body: Record<string, unknown>): AgentAdapter & { answers: string[] } {
  const fake = new FakeAgent();
  const answers: string[] = [];
  return {
    name: fake.name,
    answers,
    async run(task, opts) {
      const res = await post("/api/runs/ask", body);
      const got = (await res.json()) as unknown;
      expect(res.status).toBe(200);
      expect(askRunCommand.response.safeParse(got).success).toBe(true);
      answers.push((got as { answer: string }).answer);
      return fake.run(task, opts);
    },
  };
}

let dir: string;
let repo: string;
let server: Server;
let base: string;
let seen: DaemonEvent[];
let agent: AgentAdapter & { answers: string[] };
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

/** A second repo in `dir`, like the first, that the edit API made in beforeEach never looked at. */
async function freshRepo(): Promise<string> {
  const at = path.join(dir, "fresh");
  await mkdir(path.join(at, "src"), { recursive: true });
  await writeFile(path.join(at, REL), TABLE);
  await writeFile(path.join(at, ".gitignore"), ".inspa/\n");
  git(at, "init", "-q", "-b", "main");
  git(at, "config", "user.email", "t@example.com");
  git(at, "config", "user.name", "T");
  git(at, "add", "-A");
  git(at, "commit", "-q", "-m", "init");
  return at;
}

/** The held-step refs in `repo`. */
const heldRefs = () => git(repo, "for-each-ref", "--format=%(refname)", "refs/inspa/held-steps/").split("\n").filter(Boolean);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "inspa-runs-answer-"));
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
  stop = events.subscribe((f) => void seen.push(f.event));
  agent = askingAgent();
  const handle = createEditApi({ root: repo, agent: () => agent, events });
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (!handle(req, res, url.pathname)) res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  stop();
  if (server?.listening) await new Promise<void>((r) => server.close(() => r()));
  await rm(dir, { recursive: true, force: true });
});

describe("runs.answer and runs.resolve routes (#443, RN-6, RN-7)", () => {
  it("a run that asks waits for runs.answer, refuses what the command refuses, then lands", async () => {
    const edit = post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" });
    const q = await until(() => seen.find((e) => e.type === "run.question"));
    expect(RunEventSchema.safeParse(q).success).toBe(true);
    if (q.type !== "run.question") throw new Error("not a question");
    expect(q).toMatchObject({ text: "Every tab, or only All?", quickAnswers: ["Every tab", "Only All"], target: TABLE_EL.src });
    const { runId, questionId } = q;

    // Open for a tab that comes later.
    const open = (await (await fetch(`${base}/api/runs/questions`)).json()) as { questions: Array<{ runId: string; questionId: string }> };
    expect(open.questions).toEqual([expect.objectContaining({ runId, questionId })]);

    // What the command refuses, the route refuses, and the run keeps waiting.
    for (const bad of [
      { runId, questionId, answer: "   " },
      { runId, questionId },
      { runId: "../x", questionId, answer: "Every tab" },
      { runId, questionId: "", answer: "Every tab" },
    ]) {
      expect(answerRunCommand.request.safeParse(bad).success).toBe(false);
      const res = await post("/api/runs/answer", bad);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false, reason: "invalid-request" });
    }
    expect(agent.answers).toEqual([]);
    expect(seen.some((e) => e.type === "run.state" && e.runId === runId)).toBe(false);

    // Not that question, or not a run: refused, still waiting.
    expect((await post("/api/runs/answer", { runId, questionId: "q999", answer: "Every tab" })).status).toBe(409);
    expect((await post("/api/runs/answer", { runId: "no-such-run", questionId, answer: "Every tab" })).status).toBe(404);
    // A run asking a question has no clash and no failure card.
    const notConflict = await post("/api/runs/resolve", { kind: "merge", runId, choice: "keep-ours" });
    expect(notConflict.status).toBe(409);
    expect(await notConflict.json()).toMatchObject({ reason: "not-conflict" });

    const ok = await post("/api/runs/answer", { runId, questionId, answer: "Every tab" });
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body).toEqual({ ok: true, runId, questionId });
    expect(answerRunCommand.response.safeParse(body).success).toBe(true);

    const done = await edit;
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ ok: true, jobId: runId });
    expect(agent.answers).toEqual(["Every tab"]);
    expect(seen.find((e) => e.type === "run.state" && e.runId === runId && e.state === "running")).toBeDefined();
    expect(seen.findLast((e) => e.type === "run.state" && e.runId === runId)).toMatchObject({ state: "landed" });
  });

  it("runs.resolve refuses a choice the card does not offer with 400, and a failure pick with 409 not-failed", async () => {
    for (const bad of [
      { kind: "merge", runId: "r1", choice: "undo-step" },
      { kind: "failure", runId: "r1", choice: "keep-ours" },
      { kind: "other", runId: "r1", choice: "fix" },
      { kind: "merge", choice: "keep-ours" },
    ]) {
      expect(resolveRunCommand.request.safeParse(bad).success).toBe(false);
      const res = await post("/api/runs/resolve", bad);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false, reason: "invalid-request" });
    }
    const failure = await post("/api/runs/resolve", { kind: "failure", runId: "r1", choice: "undo-step" });
    expect(failure.status).toBe(409);
    expect(await failure.json()).toMatchObject({ ok: false, reason: "not-failed" });
    const missing = await post("/api/runs/resolve", { kind: "merge", runId: "r1", choice: "keep-ours" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ ok: false, reason: "not-found" });
  });

  it("RN-10: a failed run's step is held back, and runs.resolve picks on its failure card once", async () => {
    const BROKEN = TABLE.replace('className="invoice-table"', "className={broken.");
    agent = {
      name: "breaking",
      answers: [],
      async run(_task, opts) {
        await opts.beforeWrite?.(REL);
        await writeFile(path.join(repo, REL), BROKEN);
        await opts.afterWrite?.(REL);
        opts.onEvent?.({ type: "file-changed", message: `Edited ${REL}`, file: REL });
        await new Promise((r) => setTimeout(r, 60));
        throw new Error("TypeError: broken is not defined");
      },
    };
    await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" });
    const failed = await until(() => seen.find((e) => e.type === "run.state" && e.state === "failed"));
    expect(RunEventSchema.safeParse(failed).success).toBe(true);
    if (failed.type !== "run.state" || !failed.failure) throw new Error("no failure card");
    const runId = failed.runId;
    const ref = `refs/inspa/held-steps/${runId}`;
    expect(failed.failure).toMatchObject({ step: 1, triedFix: false, choices: ["fix", "undo-step", "retry-from-last-good"], ref });
    // The session never moves onto broken code: the file is back, the broken step is kept.
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(TABLE);
    expect(git(repo, "show", `${ref}:${REL}`)).toBe(BROKEN.trim());

    // A merge pick on it: it has no clash.
    expect((await post("/api/runs/resolve", { kind: "merge", runId, choice: "keep-ours" })).status).toBe(404);

    const undo = await post("/api/runs/resolve", { kind: "failure", runId, choice: "undo-step" });
    expect(undo.status).toBe(200);
    const undone = await undo.json();
    expect(undone).toEqual({ ok: true, runId });
    expect(resolveRunCommand.response.safeParse(undone).success).toBe(true);
    expect(() => git(repo, "rev-parse", "--verify", "-q", ref)).toThrow();
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(TABLE);
    // Picked once: the card is gone.
    const again = await post("/api/runs/resolve", { kind: "failure", runId, choice: "undo-step" });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ reason: "not-failed" });
  });

  it("RN-10 fix: after a fix pick, one edit starts from the held step and lands; its held step goes", async () => {
    const BROKEN = TABLE.replace('className="invoice-table"', "className={broken.");
    const FIXED = TABLE.replace('className="invoice-table"', 'className="invoice-table tinted"');
    const fixer = { saw: "", prompt: "" };
    let fixing = false;
    agent = {
      name: "breaking-then-fixing",
      answers: [],
      async run(task, opts) {
        if (fixing) {
          fixer.saw = await readFile(path.join(repo, REL), "utf8");
          fixer.prompt = task.prompt;
        }
        await opts.beforeWrite?.(REL);
        await writeFile(path.join(repo, REL), fixing ? FIXED : BROKEN);
        await opts.afterWrite?.(REL);
        opts.onEvent?.({ type: "file-changed", message: `Edited ${REL}`, file: REL });
        await new Promise((r) => setTimeout(r, 60));
        if (!fixing) throw new Error("TypeError: broken is not defined");
        return { summary: "Fixed the class name." };
      },
    };
    await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" });
    const failed = await until(() => seen.find((e) => e.type === "run.state" && e.state === "failed"));
    if (failed.type !== "run.state" || !failed.failure) throw new Error("no failure card");
    const runId = failed.runId;
    const ref = `refs/inspa/held-steps/${runId}`;
    expect(heldRefs()).toEqual([ref]);

    // No fix picked yet: an edit can't start from the held step, and nothing is written.
    fixing = true;
    const early = await post("/api/edit", { selection: TABLE_EL, prompt: "fix it", fromHeldStep: runId });
    expect(early.status).toBe(409);
    expect(await early.json()).toMatchObject({ ok: false, reason: "not-fixed" });
    expect(fixer.saw).toBe("");
    // Not a run id: refused as the request it is.
    expect((await post("/api/edit", { selection: TABLE_EL, prompt: "fix it", fromHeldStep: "../x" })).status).toBe(400);

    expect((await post("/api/runs/resolve", { kind: "failure", runId, choice: "fix" })).status).toBe(200);
    // The pick keeps the held step: a new edit API (a restart) would not prune it while the pick waits.
    expect(heldRefs()).toEqual([ref]);

    const fixed = await post("/api/edit", { selection: TABLE_EL, prompt: "fix it", fromHeldStep: runId });
    expect(fixed.status).toBe(200);
    expect(await fixed.json()).toMatchObject({ ok: true, files: [REL] });
    // The agent started from the broken step and was told what broke.
    expect(fixer.saw).toBe(BROKEN);
    expect(fixer.prompt).toContain("The files already hold the step that failed");
    expect(fixer.prompt).toContain("broken is not defined");
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(FIXED);
    await until(() => (heldRefs().length === 0 ? true : undefined));

    // The pick is used up.
    const twice = await post("/api/edit", { selection: TABLE_EL, prompt: "fix it", fromHeldStep: runId });
    expect(twice.status).toBe(409);
    expect(await twice.json()).toMatchObject({ reason: "not-fixed" });
  });

  it("RN-10 fix refused: the failure card comes back, so undo-step can still be picked and the held step goes", async () => {
    const BROKEN = TABLE.replace('className="invoice-table"', "className={broken.");
    let calls = 0;
    agent = {
      name: "breaking",
      answers: [],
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
    await post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" });
    const failed = await until(() => seen.find((e) => e.type === "run.state" && e.state === "failed"));
    if (failed.type !== "run.state" || !failed.failure) throw new Error("no failure card");
    const runId = failed.runId;
    const ref = `refs/inspa/held-steps/${runId}`;
    expect(heldRefs()).toEqual([ref]);
    expect((await post("/api/runs/resolve", { kind: "failure", runId, choice: "fix" })).status).toBe(200);
    // While the card is gone the pick waits: picking on it again is refused.
    expect((await post("/api/runs/resolve", { kind: "failure", runId, choice: "undo-step" })).status).toBe(409);

    // Someone saved the file meanwhile: the held step no longer sits on it, so the fix is refused and nothing is written.
    const SAVED = TABLE.replace("<tbody />", "<tbody>{null}</tbody>");
    await writeFile(path.join(repo, REL), SAVED);
    const cardsBefore = seen.filter((e) => e.type === "run.state" && e.state === "failed" && e.runId === runId).length;
    const refused = await post("/api/edit", { selection: TABLE_EL, prompt: "fix it", fromHeldStep: runId });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ ok: false, reason: "invalid-request" });
    expect(calls).toBe(1);
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(SAVED);

    // The card is back on the event socket, with its whole detail, and the held step is still kept.
    const back = await until(() => {
      const cards = seen.filter((e) => e.type === "run.state" && e.state === "failed" && e.runId === runId);
      return cards.length > cardsBefore ? cards.at(-1) : undefined;
    });
    expect(RunEventSchema.safeParse(back).success).toBe(true);
    if (back.type !== "run.state") throw new Error("not a run.state");
    expect(back.failure).toEqual(failed.failure);
    expect(back.message).toBeTruthy();
    expect(heldRefs()).toEqual([ref]);

    // Undo the step on the card that came back: the held step goes, and the fix pick with it.
    const undo = await post("/api/runs/resolve", { kind: "failure", runId, choice: "undo-step" });
    expect(undo.status).toBe(200);
    await until(() => (heldRefs().length === 0 ? true : undefined));
    expect(await readFile(path.join(repo, REL), "utf8")).toBe(SAVED);
    const late = await post("/api/edit", { selection: TABLE_EL, prompt: "fix it", fromHeldStep: runId });
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ reason: "not-fixed" });
    expect(calls).toBe(1);
  });

  it("RN-10 fix refused: the desk shows the card again, keeps the fix pick, and any other pick ends it", () => {
    const events = createEventBus();
    const heard: DaemonEvent[] = [];
    events.subscribe((f) => void heard.push(f.event));
    const desk = new RunDesk(repo, events);
    const failure = { step: 1, error: { message: "broke" }, triedFix: false, choices: ["fix", "undo-step"] as const, ref: "refs/inspa/held-steps/r1" };
    desk.failed("r1", failure.choices, "broke", { ...failure, choices: [...failure.choices] });
    expect(desk.pickOnFailure("r1", "fix")).toBe("ok");
    expect(desk.takeFix("r1")).toEqual({ error: "broke" });
    // Going: the held step is in use, and the card can't be picked on.
    expect(desk.hasFailure("r1")).toBe(true);
    expect(desk.pickOnFailure("r1", "undo-step")).toBe("not-failed");
    desk.keepFix("r1", "A file changed since.");
    expect(heard.at(-1)).toMatchObject({
      type: "run.state",
      runId: "r1",
      state: "failed",
      message: "A file changed since.",
      failure: { choices: ["fix", "undo-step"] },
    });
    expect(RunEventSchema.safeParse(heard.at(-1)).success).toBe(true);
    expect(desk.pickOnFailure("r1", "undo-step")).toBe("ok");
    expect(desk.takeFix("r1")).toBeUndefined();
    expect(desk.hasFailure("r1")).toBe(false);

    // A fix that took the held step's place ends it for good.
    desk.failed("r2", ["fix"], "broke");
    desk.pickOnFailure("r2", "fix");
    desk.takeFix("r2");
    desk.fixDone("r2");
    expect(desk.hasFailure("r2")).toBe(false);
    expect(desk.takeFix("r2")).toBeUndefined();
  });

  it("RN-10 fix stopped (setup threw before the stream ended it): the card comes back with what stopped it; a no-op once ended", () => {
    const events = createEventBus();
    const heard: DaemonEvent[] = [];
    events.subscribe((f) => void heard.push(f.event));
    const desk = new RunDesk(repo, events);
    const failure = { step: 1, error: { message: "broke" }, triedFix: false, choices: ["fix", "undo-step"] as const, ref: "refs/inspa/held-steps/r1" };
    desk.failed("r1", failure.choices, "broke", { ...failure, choices: [...failure.choices] });
    desk.pickOnFailure("r1", "fix");
    desk.takeFix("r1");
    desk.fixStopped("r1", "The held step could not be read");
    expect(heard.at(-1)).toMatchObject({
      type: "run.state",
      runId: "r1",
      state: "failed",
      message: "The held step could not be read",
      failure: { choices: ["fix", "undo-step"] },
    });
    expect(RunEventSchema.safeParse(heard.at(-1)).success).toBe(true);
    expect(desk.pickOnFailure("r1", "undo-step")).toBe("ok");
    expect(desk.hasFailure("r1")).toBe(false);

    // The stream already ended the fix (it landed, or was refused and the card came back): nothing more happens.
    desk.failed("r2", ["fix"], "broke");
    desk.pickOnFailure("r2", "fix");
    desk.takeFix("r2");
    desk.fixDone("r2");
    const count = heard.length;
    desk.fixStopped("r2", "late");
    expect(heard.length).toBe(count);
    expect(desk.hasFailure("r2")).toBe(false);
    expect(desk.takeFix("r2")).toBeUndefined();
    // Never picked fix at all: nothing to bring back.
    desk.fixStopped("r3");
    expect(desk.hasFailure("r3")).toBe(false);
    expect(heard.length).toBe(count);
  });

  it("RN-10: the desk refuses a choice the failure card does not offer, and keeps the card for one pick", () => {
    const desk = new RunDesk(repo);
    expect(desk.pickOnFailure("r1", "fix")).toBe("not-failed");
    desk.failed("r1", ["fix", "undo-step"]);
    expect(desk.pickOnFailure("r1", "retry-from-last-good")).toBe("not-offered");
    expect(desk.pickOnFailure("r1", "fix")).toBe("ok");
    expect(desk.pickOnFailure("r1", "fix")).toBe("not-failed");
  });

  it("RN-10 cleanup: a held step left by an earlier daemon has no card, so a new edit API drops it", async () => {
    repo = await freshRepo();
    const head = git(repo, "rev-parse", "HEAD");
    git(repo, "update-ref", "refs/inspa/held-steps/old-run", head);
    git(repo, "update-ref", "refs/inspa/held-steps/kept-run", head);
    const desk = new RunDesk(repo);
    desk.failed("kept-run", ["fix", "undo-step"]);
    createEditApi({ root: repo, agent: () => agent, desk });
    await until(() => (heldRefs().includes("refs/inspa/held-steps/old-run") ? undefined : true));
    // The card this daemon still shows keeps its held step; the session and the files never moved.
    expect(heldRefs()).toEqual(["refs/inspa/held-steps/kept-run"]);
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("RN-10 cleanup: a failure card pushed out by newer ones loses its held step", async () => {
    repo = await freshRepo();
    const head = git(repo, "rev-parse", "HEAD");
    const desk = new RunDesk(repo);
    for (let i = 0; i < 50; i++) {
      git(repo, "update-ref", `refs/inspa/held-steps/old-${i}`, head);
      expect(desk.failed(`old-${i}`, ["undo-step"])).toEqual([]);
    }
    // The desk alone: the 51st card pushes the oldest out, and that one can't be picked on any more.
    expect(desk.failed("other-run", ["undo-step"])).toEqual(["old-0"]);
    expect(desk.hasFailure("old-0")).toBe(false);
    expect(desk.pickOnFailure("old-0", "undo-step")).toBe("not-failed");
    git(repo, "update-ref", "-d", "refs/inspa/held-steps/old-0");

    // Through the edit API: one more failed run pushes old-1 out, and its held step goes.
    const BROKEN = TABLE.replace('className="invoice-table"', "className={broken.");
    agent = {
      name: "breaking",
      answers: [],
      async run(_task, opts) {
        await opts.beforeWrite?.(REL);
        await writeFile(path.join(repo, REL), BROKEN);
        await opts.afterWrite?.(REL);
        opts.onEvent?.({ type: "file-changed", message: `Edited ${REL}`, file: REL });
        await new Promise((r) => setTimeout(r, 60));
        throw new Error("TypeError: broken is not defined");
      },
    };
    const api = createEditApi({ root: repo, agent: () => agent, desk, events: createEventBus() });
    const srv = createServer((req, res) => {
      if (!api(req, res, new URL(req.url ?? "/", "http://x").pathname)) res.writeHead(404).end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const at = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
      const res = await fetch(`${at}/api/edit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ selection: TABLE_EL, prompt: "tint the table" }),
      });
      expect(res.ok).toBe(false);
      await until(() => (heldRefs().includes("refs/inspa/held-steps/old-1") ? undefined : true));
      // old-2 to old-49 and the new run's held step; the new run's card is on the desk, old-2's still is.
      const refs = heldRefs();
      expect(refs).toHaveLength(49);
      expect(refs.filter((r) => !/\/old-\d+$/.test(r))).toHaveLength(1);
      expect(desk.hasFailure("old-2")).toBe(true);
      expect(desk.hasFailure(refs.find((r) => !/\/old-\d+$/.test(r))!.slice("refs/inspa/held-steps/".length))).toBe(true);
      // The session never moved onto the broken step.
      expect(await readFile(path.join(repo, REL), "utf8")).toBe(TABLE);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});

describe("runs.ask and runs.questions routes (#443, RN-6, MCP ask_designer)", () => {
  it("refuses what runs.ask refuses with 400, and an ask with no run going with 409 no-run", async () => {
    for (const bad of [
      { text: "   " },
      {},
      { text: "Which tab?", runId: "../x" },
      { text: "Which tab?", quickAnswers: "Every tab" },
      { text: "x".repeat(1001) },
    ]) {
      expect(askRunCommand.request.safeParse(bad).success).toBe(false);
      const res = await post("/api/runs/ask", bad);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ ok: false, reason: "invalid-request" });
    }
    const none = await post("/api/runs/ask", { text: "Which tab?" });
    expect(none.status).toBe(409);
    expect(await none.json()).toMatchObject({ ok: false, reason: "no-run" });
    const open = await (await fetch(`${base}/api/runs/questions`)).json();
    expect(open).toEqual({ questions: [] });
    expect(runQuestionsCommand.response.safeParse(open).success).toBe(true);
  });

  it("an ask_designer call parks the going run on its card until runs.answer, as runs.questions lists it", async () => {
    const quickAnswers = ["Every tab", "  ", "Only All", "A", "B", "C", "D", "E"];
    agent = mcpAskingAgent({ text: "Every tab, or only All?", quickAnswers, target: TABLE_EL.src });
    const edit = post("/api/edit", { selection: TABLE_EL, prompt: "tint the table" });
    const q = await until(() => seen.find((e) => e.type === "run.question"));
    expect(RunEventSchema.safeParse(q).success).toBe(true);
    if (q.type !== "run.question") throw new Error("not a question");
    // Blank quick answers dropped, six kept, never refused (as lenient as the tool's input).
    expect(q).toMatchObject({ text: "Every tab, or only All?", quickAnswers: ["Every tab", "Only All", "A", "B", "C", "D"], target: TABLE_EL.src });

    const open = await (await fetch(`${base}/api/runs/questions`)).json();
    expect(runQuestionsCommand.response.safeParse(open).success).toBe(true);
    expect(open).toEqual({
      questions: [{ runId: q.runId, questionId: q.questionId, text: q.text, quickAnswers: q.quickAnswers, target: TABLE_EL.src }],
    });
    expect(agent.answers).toEqual([]);

    expect((await post("/api/runs/answer", { runId: q.runId, questionId: q.questionId, answer: "Only All" })).status).toBe(200);
    const done = await edit;
    expect(await done.json()).toMatchObject({ ok: true, jobId: q.runId });
    expect(agent.answers).toEqual(["Only All"]);
    expect(await (await fetch(`${base}/api/runs/questions`)).json()).toEqual({ questions: [] });
  });
});
