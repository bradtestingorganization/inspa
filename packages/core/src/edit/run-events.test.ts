import { type RunCard, RunCardSchema, type RunEvent, RunEventSchema } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { applyRunEvent, editRunEvents, isRunCardEnded } from "./run-events.js";

const author = { person: "Maya", agent: "claude", model: "claude-sonnet" };
const created = (runId: string, extra: Partial<Extract<RunEvent, { type: "run.created" }>> = {}): RunEvent => ({
  type: "run.created",
  runId,
  at: "2026-11-28T10:00:00Z",
  prompt: "Make overdue rows impossible to miss",
  author,
  state: "running",
  ...extra,
});
const fold = (events: readonly RunEvent[], from: readonly RunCard[] = []) => events.reduce(applyRunEvent, from);
const held = { id: "r1", ref: "refs/inspa/runs/r1", reasons: ["files" as const], maxFiles: 5 };

describe("the cards that need the designer (#443)", () => {
  it("holds a question on the card while the run waits, and drops it once the run goes on", () => {
    const asked = fold([
      created("r1"),
      { type: "run.progress", runId: "r1", at: "t1", activity: "Editing useInvoices.ts" },
      { type: "run.question", runId: "r1", at: "t2", questionId: "q1", text: "Every tab, or only All?", quickAnswers: ["Every tab", "Only All"] },
    ]);
    expect(RunCardSchema.safeParse(asked[0]).success).toBe(true);
    expect(asked[0]).toMatchObject({ state: "waiting", question: { questionId: "q1", quickAnswers: ["Every tab", "Only All"] } });
    expect(asked[0]?.activity).toBeUndefined();
    const answered = fold([{ type: "run.state", runId: "r1", at: "t3", state: "running" }], asked);
    expect(answered[0]?.state).toBe("running");
    expect(answered[0]?.question).toBeUndefined();
  });

  it("keeps both versions while in conflict, and the failure with its choices once failed", () => {
    const version = (who: string) => ({ who, source: "<Pill />", location: "src/StatusPill.tsx:8" });
    const merge = { element: "StatusPill", ours: version("Yours"), theirs: version("Maya's") };
    const clashed = fold([created("r1"), { type: "run.state", runId: "r1", at: "t1", state: "conflict", merge }]);
    expect(clashed[0]).toMatchObject({ state: "conflict", merge });
    expect(fold([{ type: "run.state", runId: "r1", at: "t2", state: "landing" }], clashed)[0]?.merge).toBeUndefined();
    const failure = { step: 2, error: { message: "TypeError at InvoiceTable.tsx:42" }, triedFix: true, choices: ["fix" as const, "undo-step" as const] };
    const failed = fold([{ type: "run.state", runId: "r1", at: "t3", state: "failed", failure }], clashed);
    expect(RunCardSchema.safeParse(failed[0]).success).toBe(true);
    expect(failed[0]).toMatchObject({ state: "failed", failure });
    expect(failed[0]?.merge).toBeUndefined();
    // An ended run's card no longer takes a question.
    expect(fold([{ type: "run.question", runId: "r1", at: "t4", questionId: "q1", text: "Still there?" }], failed)).toBe(failed);
  });
});

describe("run events (#314)", () => {
  it("folds a run into its card: step, agent and running cost, then landed", () => {
    const cards = fold([
      created("r1", { plan: ["Tint overdue rows", "Bold the amount", "Sort overdue first"] }),
      { type: "run.progress", runId: "r1", at: "t1", step: { n: 1, of: 3 }, activity: "Reading InvoiceTable.tsx" },
      { type: "run.cost", runId: "r1", at: "t2", usage: { provider: "claude", costUsd: 0.02 } },
      { type: "run.progress", runId: "r1", at: "t3", step: { n: 2, of: 3, title: "Bold the amount" }, file: "src/InvoiceTable.tsx" },
      { type: "run.cost", runId: "r1", at: "t4", usage: { provider: "claude", costUsd: 0.04, inputTokens: 1200 }, today: { usd: 1.12, capUsd: 5 } },
    ]);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(RunCardSchema.safeParse(card).success).toBe(true);
    expect(card).toMatchObject({
      id: "r1",
      author,
      state: "running",
      step: { n: 2, of: 3, title: "Bold the amount" },
      file: "src/InvoiceTable.tsx",
      activity: "Reading InvoiceTable.tsx",
      usage: { costUsd: 0.04, inputTokens: 1200 },
      today: { usd: 1.12, capUsd: 5 },
      createdAt: "2026-11-28T10:00:00Z",
      updatedAt: "t4",
    });
    const landed = fold([{ type: "run.state", runId: "r1", at: "t5", state: "landed", headline: "Overdue rows louder" }], cards)[0]!;
    expect(landed.state).toBe("landed");
    expect(landed.headline).toBe("Overdue rows louder");
    expect(landed.activity).toBeUndefined();
    expect(isRunCardEnded(landed.state)).toBe(true);
    expect(RunCardSchema.safeParse(landed).success).toBe(true);
  });

  it("keeps a cost the provider didn't report absent, never 0", () => {
    const [card] = fold([created("r1"), { type: "run.cost", runId: "r1", at: "t", usage: { provider: "openai", inputTokens: 900, outputTokens: 120 } }]);
    expect(card?.usage).toEqual({ provider: "openai", inputTokens: 900, outputTokens: 120 });
    expect(card?.usage?.costUsd).toBeUndefined();
    expect(card && "today" in card).toBe(false);
  });

  it("shows what a lane run done working waits for while it waits to land, and drops it once it lands", () => {
    const wait = { runId: "r0", holder: "Maya", scope: "StatusPill.tsx" };
    const running = fold([created("r3", { state: "running" })]);
    const waiting = fold([{ type: "run.state", runId: "r3", at: "t", state: "running", waitingOn: wait }], running);
    expect(waiting[0]?.state).toBe("running");
    expect(waiting[0]?.waitingOn).toEqual(wait);
    // A running event without it: it no longer waits.
    expect(fold([{ type: "run.state", runId: "r3", at: "t", state: "running" }], waiting)[0]?.waitingOn).toBeUndefined();
    expect(fold([{ type: "run.state", runId: "r3", at: "t", state: "landing" }], waiting)[0]?.waitingOn).toBeUndefined();
  });

  it("shows what a queued run waits for until it starts, and needs-you only from needsApproval", () => {
    const wait = { runId: "r0", holder: "Maya", scope: "StatusPill" };
    const queued = fold([created("r2", { state: "queued", waitingOn: wait, prompt: "Overdue pill uses danger" })]);
    expect(queued[0]?.waitingOn).toEqual(wait);
    const running = fold([{ type: "run.state", runId: "r2", at: "t", state: "running" }], queued);
    expect(running[0]?.waitingOn).toBeUndefined();
    // Waiting without needsApproval is not "needs you".
    const waiting = fold([{ type: "run.state", runId: "r2", at: "t", state: "waiting" }], running);
    expect(waiting[0]?.needsApproval).toBeUndefined();
    const heldCard = fold([{ type: "run.state", runId: "r2", at: "t", state: "waiting", needsApproval: { ...held, id: "r2" } }], running);
    expect(heldCard[0]?.needsApproval?.reasons).toEqual(["files"]);
    // Approved: it lands and the hold ends.
    expect(fold([{ type: "run.state", runId: "r2", at: "t", state: "landed" }], heldCard)[0]?.needsApproval).toBeUndefined();
  });

  it("keeps cards in creation order, ignores repeats and runs it never saw, and leaves an ended run alone but for its cost", () => {
    const cards = fold([created("a"), created("b", { parentRunId: "a" })]);
    expect(cards.map((c) => [c.id, c.parentRunId])).toEqual([
      ["a", undefined],
      ["b", "a"],
    ]);
    expect(applyRunEvent(cards, created("a", { prompt: "again" }))).toBe(cards);
    expect(applyRunEvent(cards, { type: "run.progress", runId: "zz", at: "t", activity: "Hello" })).toBe(cards);
    const stopped = fold([{ type: "run.state", runId: "a", at: "t", state: "stopped", message: "Stopped by Maya." }], cards);
    expect(applyRunEvent(stopped, { type: "run.progress", runId: "a", at: "t", activity: "Late" })).toBe(stopped);
    expect(applyRunEvent(stopped, { type: "run.state", runId: "a", at: "t", state: "running" })).toBe(stopped);
    const final = fold([{ type: "run.cost", runId: "a", at: "t9", usage: { provider: "claude", costUsd: 0.01 } }], stopped);
    expect(final[0]?.usage?.costUsd).toBe(0.01);
    expect(final[0]?.message).toBe("Stopped by Maya.");
    expect(final[1]).toBe(cards[1]);
  });
});

describe("today's edit stream as run events (#314)", () => {
  const selection = { src: "src/InvoiceTable.tsx:42:7", component: "InvoiceTable", also: [{ src: "src/StatusPill.tsx:3:1" }] };
  const started = { type: "started" as const, jobId: "job-1", root: "/repo", selection, prompt: "Make overdue rows louder", agent: "fake", at: "t0" };
  const done = { type: "done" as const, jobId: "job-1", files: ["src/InvoiceTable.tsx"], summary: "Done", durationMs: 1200 };

  it("turns a fake-agent edit into a card that goes running → landed with its cost", () => {
    const toRun = editRunEvents({ person: "Maya", plan: ["Tint overdue rows", "Bold the amount\nand more"] });
    const items = [
      { type: "thread" as const, id: "t1" },
      started,
      { type: "context" as const, jobId: "job-1", summary: "<InvoiceTable>", context: { target: { file: "src/InvoiceTable.tsx", line: 42 } } },
      { type: "agent-output" as const, jobId: "job-1", event: { type: "text" as const, message: "Let me look at the table." } },
      { type: "agent-output" as const, jobId: "job-1", event: { type: "tool" as const, tool: "Read", message: "Reading InvoiceTable.tsx" } },
      {
        type: "agent-output" as const,
        jobId: "job-1",
        event: { type: "file-changed" as const, file: "src/InvoiceTable.tsx", message: "Edited InvoiceTable.tsx" },
      },
      { type: "files-changed" as const, jobId: "job-1", files: ["src/InvoiceTable.tsx"] },
      { ...done, headline: "Overdue rows louder", usage: { provider: "fake", costUsd: 0.04 }, history: 0 },
    ];
    const events = items.flatMap((item, i) => toRun(item, `t${i}`));
    for (const e of events) expect(RunEventSchema.safeParse(e).success).toBe(true);
    expect(events.map((e) => e.type)).toEqual(["run.created", "run.progress", "run.progress", "run.cost", "run.state"]);
    expect(events[0]).toEqual({
      type: "run.created",
      runId: "job-1",
      at: "t0",
      prompt: "Make overdue rows louder",
      author: { person: "Maya", agent: "fake" },
      state: "running",
      targets: ["src/InvoiceTable.tsx:42:7", "src/StatusPill.tsx:3:1"],
      plan: ["Tint overdue rows", "Bold the amount"],
    });

    let cards: readonly RunCard[] = [];
    const seen: string[] = [];
    for (const e of events) {
      cards = applyRunEvent(cards, e);
      seen.push(cards[0]!.state);
    }
    expect(seen).toEqual(["running", "running", "running", "running", "landed"]);
    expect(cards[0]).toMatchObject({ state: "landed", headline: "Overdue rows louder", file: "src/InvoiceTable.tsx", usage: { costUsd: 0.04 } });
    // Today's stream marks no plan step, so none is made up.
    expect(cards[0]?.step).toBeUndefined();
  });

  it("counts a multi-file edit's parts, done and failed, in any order", () => {
    const toRun = editRunEvents();
    const group = (index: number, state: "queued" | "running" | "done" | "failed") => ({
      type: "group" as const,
      jobId: "job-1",
      index,
      of: 3,
      file: `src/F${index}.tsx`,
      elements: 1,
      state,
    });
    const events = [
      started,
      group(0, "queued"),
      group(1, "queued"),
      group(2, "queued"),
      group(2, "running"),
      group(0, "running"),
      group(2, "done"),
      group(0, "failed"),
    ].flatMap((item) => toRun(item, "t"));
    const progress = events.filter((e) => e.type === "run.progress");
    expect(progress.at(-1)).toMatchObject({ parts: { of: 3, done: 1, failed: 1 } });
    expect(progress.find((e) => e.file === "src/F2.tsx")).toBeDefined();
    const card = events.reduce(applyRunEvent, [] as readonly RunCard[])[0];
    expect(card?.parts).toEqual({ of: 3, done: 1, failed: 1 });
  });

  it("holds an ask-first run as waiting with needsApproval, and maps errors to stopped or failed", () => {
    const toRun = (item: Parameters<ReturnType<typeof editRunEvents>>[0]) => editRunEvents({ parentRunId: "job-0" })(item, "t");
    const heldEvents = toRun({ ...done, needsApproval: { ...held, id: "job-1" } });
    expect(heldEvents).toEqual([
      { type: "run.state", runId: "job-1", at: "t", parentRunId: "job-0", state: "waiting", needsApproval: { ...held, id: "job-1" } },
    ]);
    const error = { type: "error" as const, jobId: "job-1", files: [], durationMs: 5 };
    expect(toRun({ ...error, reason: "cancelled", message: "Stopped." })[0]).toMatchObject({ state: "stopped", message: "Stopped." });
    expect(toRun({ ...error, reason: "agent-failed", message: "The agent could not sign in." })[0]).toMatchObject({ state: "failed" });
    for (const e of [...heldEvents, ...toRun({ ...error, reason: "timeout", message: "x" })]) expect(RunEventSchema.safeParse(e).success).toBe(true);
  });

  it("names the guest and the sandbox on a guest run's approval card (RN-5), and only there", () => {
    const guest = { person: "Sam", sandbox: "guest" as const };
    const toGuest = editRunEvents({ person: "Sam", guest });
    const [waiting] = toGuest({ ...done, needsApproval: { ...held, id: "job-1" } }, "t");
    expect(waiting).toEqual({ type: "run.state", runId: "job-1", at: "t", state: "waiting", needsApproval: { ...held, id: "job-1" }, guest });
    expect(RunEventSchema.safeParse(waiting).success).toBe(true);
    // A guest run that lands needs nobody: no approval card, no guest on it.
    expect(toGuest(done, "t").at(-1)).not.toHaveProperty("guest");
    // The host's own run never carries a guest.
    expect(editRunEvents()({ ...done, needsApproval: { ...held, id: "job-1" } }, "t")[0]).not.toHaveProperty("guest");
    // The card keeps who it was for while it waits.
    const card = fold([created("job-1", { author: { person: "Sam", agent: "claude" } }), waiting!])[0];
    expect(card?.guest).toEqual(guest);
  });

  it("cuts a long activity line to one card line", () => {
    const toRun = editRunEvents();
    const [e] = toRun({ type: "agent-output", jobId: "job-1", event: { type: "status", message: `  ${"x".repeat(500)}\nsecond line` } }, "t");
    expect(e?.type === "run.progress" && e.activity?.length).toBe(200);
    expect(e?.type === "run.progress" && e.activity?.endsWith("…")).toBe(true);
    expect(toRun({ type: "agent-output", jobId: "job-1", event: { type: "status", message: "  \n " } }, "t")).toEqual([]);
  });
});
