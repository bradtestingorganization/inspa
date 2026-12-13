// History as a conversation (#879): the session's steps and skipped runs map to C11's entries.
import { describe, expect, it } from "vitest";
import { HistoryEntrySchema, SessionHistorySchema } from "@inspa/protocol";
import { renumberReverts, type Checkpoint, type SkippedRun } from "./session.js";
import { historyEntries, sessionHistory, turnRevertSteps, withoutPaths } from "./turns.js";

const at = (min: number, day = "2026-11-30") => `${day}T14:${String(min).padStart(2, "0")}:00.000Z`;
const start: Checkpoint = { kind: "manual", summary: "Session start", sha: "0", at: at(0, "2026-11-29") };
const step = (n: number, c: Partial<Checkpoint>): Checkpoint => ({ kind: "prompt", sha: String(n), at: at(n), ...c });

/** The fake session: a 3-step run on InvoiceTable whose third step, a behaviour change, was skipped. */
function fakeSession() {
  const run = {
    runId: "run-1",
    prompt: "Make overdue rows impossible to miss",
    component: "InvoiceTable",
    route: "/invoices",
    author: { person: "Bea", agent: "claude", model: "sonnet" },
  };
  const checkpoints: Checkpoint[] = [
    start,
    step(1, {
      kind: "inspector",
      summary: "Padding on StatusPill: space-3 → space-2",
      src: "src/StatusPill.tsx:4:5",
      component: "StatusPill",
      direct: true,
      author: { person: "Bea" },
    }),
    step(2, {
      ...run,
      src: "src/InvoiceTable.tsx:42:9",
      summary: "Tinted overdue rows danger-soft",
      usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.02 },
    }),
    step(3, {
      ...run,
      src: "src/InvoiceTable.tsx:57:11",
      summary: "Bolded the amount on overdue rows",
      usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.03 },
      check: {
        result: { attempt: 1, passed: true, findings: [], rendered: true, durationMs: 40, score: { tokens: 2, components: 0, raw: 0, share: 1 } },
        retried: false,
        marked: false,
      },
    }),
    step(4, { kind: "variant", prompt: "Empty states", summary: "Picked option B", vote: { votes: 3, of: 4 }, author: { person: "Bea", agent: "claude" } }),
  ];
  const skipped: SkippedRun[] = [
    {
      runId: "run-1",
      at: at(3, "2026-11-30").replace("14:03", "14:04"),
      prompt: run.prompt,
      summary: "Sort overdue invoices first",
      reasons: ["behaviour"],
      behaviour: ["src/useInvoices.ts: sorting/logic"],
      files: ["src/useInvoices.ts"],
      src: "src/InvoiceTable.tsx:42:9",
      component: "InvoiceTable",
      route: "/invoices",
    },
  ];
  return { id: "s1", cur: 4, checkpoints, skipped };
}

describe("historyEntries (#879)", () => {
  it("maps a 3-step run with one skipped behaviour change to one prompt turn: 2 landed changes and 1 skipped", () => {
    const entries = historyEntries(fakeSession());
    for (const e of entries) HistoryEntrySchema.parse(e);
    expect(entries.map((e) => e.kind)).toEqual(["direct", "prompt", "pick"]);
    const turn = entries[1]!;
    if (turn.kind !== "prompt") throw new Error("not a turn");
    expect(turn.steps).toEqual([2, 3]);
    expect(turn.changes.map((c) => c.status)).toEqual(["landed", "landed", "skipped"]);
    expect(turn.changes.filter((c) => c.status === "landed")).toHaveLength(2);
    expect(turn.changes.filter((c) => c.status === "skipped")).toHaveLength(1);
    const skipped = turn.changes[2]!;
    expect(skipped.behaviourChange).toBe(true);
    expect(skipped.rerun).toEqual({
      prompt: "Make overdue rows impossible to miss",
      src: "src/InvoiceTable.tsx:42:9",
      component: "InvoiceTable",
      route: "/invoices",
    });
    expect(turn.prompt).toBe("Make overdue rows impossible to miss");
    expect(turn.agent).toBe("claude");
    expect(turn.reply).toBe("Bolded the amount on overdue rows");
    expect(turn.onSystem).toBe(100);
    expect(turn.costUsd).toBeCloseTo(0.05);
    expect(turn.changes[0]).toMatchObject({
      file: "src/InvoiceTable.tsx",
      line: 42,
      element: { component: "InvoiceTable", selector: "src/InvoiceTable.tsx:42:9", screen: "/invoices" },
      screens: ["/invoices"],
    });
    expect(entries[2]).toMatchObject({ kind: "pick", optionSet: "Empty states", votes: { votes: 3, of: 4 }, here: true });
    expect(entries[0]).toMatchObject({ kind: "direct", summary: "Padding on StatusPill: space-3 → space-2", who: { person: "Bea" } });
  });

  it("groups by day, newest first, with the History button's counts", () => {
    const h = SessionHistorySchema.parse(sessionHistory(fakeSession()));
    expect(h.days.map((d) => d.day)).toEqual(["2026-11-30"]);
    expect(h.days[0]!.entries.map((e) => e.kind)).toEqual(["pick", "prompt", "direct"]);
    expect(h.counts).toEqual({ entries: 3, changes: 4 });
  });

  it("a token edit is a direct entry titled by the token, its values kept as the change's before and after (#1937)", () => {
    const s = fakeSession();
    s.checkpoints.push(
      step(5, {
        kind: "tokens",
        prompt: "Changed token brand-500 (dark)",
        summary: "Changed token brand-500 (dark) in src/tokens.css",
        tokens: ["--color-brand-500"],
        before: "#3b5bdb",
        after: "#748ffc",
      }),
    );
    s.cur = 5;
    const entry = HistoryEntrySchema.parse(historyEntries(s).at(-1));
    expect(entry.kind).toBe("direct");
    const change = entry.changes[0]!;
    expect(change).toMatchObject({ step: 5, tokens: ["--color-brand-500"], before: "#3b5bdb", after: "#748ffc" });
    expect(change.title).not.toMatch(/#3b5bdb|#748ffc/);
  });

  it("marks changes a revert step took back, and a revert of the turn only takes the ones left", () => {
    const s = fakeSession();
    s.checkpoints.push(step(5, { kind: "revert", summary: "Undid change 2", reverts: [2] }));
    s.cur = 5;
    const turn = historyEntries(s).find((e) => e.kind === "prompt")!;
    expect(turn.changes.map((c) => c.status)).toEqual(["reverted", "landed", "skipped"]);
    expect(turn.changes[0]!.revertedBy).toBe(5);
    expect(turnRevertSteps(turn, s.cur)).toEqual([3]);
    // Undo of the revert step puts the change back.
    s.cur = 4;
    expect(historyEntries(s).find((e) => e.kind === "prompt")!.changes[0]!.status).toBe("landed");
  });

  it("a draft canvas's entries carry no file paths", () => {
    const s = fakeSession();
    s.checkpoints[2] = {
      ...s.checkpoints[2]!,
      prompt: "Make rows in src/InvoiceTable.tsx louder",
      summary: "Tinted rows in src/InvoiceTable.tsx:42 danger-soft",
    };
    const finding = {
      kind: "off-token" as const,
      message: "#d92d20 in src/InvoiceTable.tsx:42 is not a token",
      file: "src/InvoiceTable.tsx",
      line: 42,
      value: "#d92d20",
      blocking: true,
    };
    const look = (attempt: 1 | 2, passed: boolean) => ({
      attempt,
      passed,
      findings: passed ? [] : [finding],
      rendered: true,
      durationMs: 40,
      shots: [{ frame: "Invoices", path: ".inspa/shots/check-1.png" }],
      score: { tokens: 0, components: 0, raw: 1, share: 0 },
    });
    s.checkpoints[3] = { ...s.checkpoints[3]!, check: { result: look(2, false), first: look(1, false), retried: true, marked: true } };
    s.skipped[0] = { ...s.skipped[0]!, prompt: "Sort rows in src/useInvoices.ts first" };
    const entries = historyEntries(s, {
      isDraft: () => true,
      files: [undefined, ["src/StatusPill.tsx"], ["src/InvoiceTable.tsx"], ["src/InvoiceTable.tsx"], ["src/A.css"]],
    });
    const text = JSON.stringify(entries);
    expect(text).not.toMatch(/\.(tsx?|jsx?|css)\b/);
    expect(text).not.toMatch(/src\//);
    const turn = entries.find((e) => e.kind === "prompt")!;
    expect(turn.changes[0]!.title).toBe("Tinted rows in danger-soft");
    expect(turn.changes[0]!.file).toBeUndefined();
    expect(turn.changes[2]!.rerun).toEqual({ prompt: "Sort rows in first", component: "InvoiceTable", route: "/invoices" });
    if (turn.kind !== "prompt") throw new Error("not a turn");
    expect(turn.prompt).toBe("Make rows in louder");
    expect(turn.check!.result.findings).toEqual([{ kind: "off-token", message: "#d92d20 in is not a token", value: "#d92d20", blocking: true }]);
    expect(turn.check!.result.shots).toBeUndefined();
    expect(HistoryEntrySchema.safeParse(turn).success).toBe(true);
  });

  it("a dropped step leaves the reverts of later revert steps pointing at the same changes", () => {
    expect(renumberReverts({ reverts: [1, 3, 4] }, 2)).toEqual({ reverts: [1, 2, 3] });
    expect(renumberReverts({ reverts: [2] }, 2)).toEqual({});
    expect(renumberReverts({ summary: "x" } as { reverts?: number[]; summary: string }, 1)).toEqual({ summary: "x" });
  });

  it("a run whose only step was skipped is still a turn", () => {
    const s = fakeSession();
    s.skipped = [{ ...s.skipped[0]!, runId: "run-2" }];
    const turn = historyEntries(s).find((e) => e.id === "rrun-2")!;
    expect(turn).toMatchObject({ kind: "prompt", steps: [], here: false });
    expect(turn.changes.map((c) => c.status)).toEqual(["skipped"]);
  });

  it("takes file names out of a sentence", () => {
    expect(withoutPaths("Bolded the amount (src/InvoiceTable.tsx:57)")).toBe("Bolded the amount");
    expect(withoutPaths("Changed Card.module.css and app/page.tsx, then tidied")).toBe("Changed and, then tidied");
  });
});
