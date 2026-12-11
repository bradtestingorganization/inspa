import { describe, expect, it } from "vitest";
import type { WorkspaceDoc } from "./canvasModel.js";
import { buildFlowReport, flowReportMarkdown, flowReportPayload, flowTouched, reportStates, type StepFacts, summaryLine } from "./flowReportModel.js";

const doc: WorkspaceDoc = {
  schemaVersion: 2,
  screens: [
    { id: "s1", route: "/invoices", viewport: "desktop", x: 0, y: 0, w: 1280, h: 800 },
    { id: "s2", route: "/invoices/42", viewport: "desktop", x: 1400, y: 0, w: 1280, h: 800, label: "Invoice | 42" },
    { id: "s3", route: "/settings", viewport: "desktop", x: 2800, y: 0, w: 1280, h: 800 },
    { id: "s4", route: "/help", viewport: "desktop", x: 4200, y: 0, w: 1280, h: 800 },
  ],
  flows: [{ id: "flow1", name: "Pay an invoice", screens: ["s1", "s2", "s3"] }],
};
const flow = doc.flows![0]!;
const decl = { query: "state", values: ["empty", "error"] };

const facts: Record<string, StepFacts> = {
  s1: { answered: true, links: ["/invoices/42", "/help", "/invoices"], offSystem: 2, verdicts: { loading: "missing", empty: "shown", error: "shown" } },
  s2: { answered: true, links: [], offSystem: 0, verdicts: { loading: "missing", empty: "missing", error: "unknown" } },
  s3: { answered: true, links: [], offSystem: null, verdicts: { loading: "shown", empty: "missing", error: "missing" } },
};

describe("flow report (#1379)", () => {
  it("maps the columns to the states the app can be put in", () => {
    expect(reportStates(decl)).toEqual({ loading: "loading", empty: "empty", error: "error" });
    // No declared states: Empty doesn't apply, Error is a failed request.
    expect(reportStates(null)).toEqual({ loading: "loading", empty: null, error: "request-error" });
  });

  it("one row per step with its states, off-system count and whether the session changed it", () => {
    const r = buildFlowReport({ doc, flow, dataStates: decl, facts, changedRoutes: ["/invoices", "/settings"], sinceHandoff: ["/settings"] });
    expect(r.complete).toBe(true);
    expect(r.steps.map((s) => [s.n, s.title, s.live, s.cells.loading, s.cells.empty, s.cells.error, s.offSystem, s.changed])).toEqual([
      [1, "Invoices", "shown", "missing", "shown", "shown", 2, "session"],
      [2, "Invoice | 42", "shown", "missing", "missing", "unknown", 0, null],
      [3, "Settings", "shown", "shown", "missing", "missing", null, "handoff"],
    ]);
    // Each cell opens the screen in that state.
    expect(r.steps[0]!.states).toEqual({ loading: "loading", empty: "empty", error: "error" });
  });

  it("the summary: steps, branches (links that are not the next step) and dead ends (no link onward, not the last step)", () => {
    const r = buildFlowReport({ doc, flow, dataStates: decl, facts });
    // Step 1 links to the next step and to /help (a branch); its link to itself doesn't count.
    expect(r.steps[0]!.branches).toEqual(["/help"]);
    expect(r.steps[0]!.deadEnd).toBe(false);
    // Step 2 has no link onward and isn't the last step; step 3 is the last, so it is no dead end.
    expect(r.steps.map((s) => s.deadEnd)).toEqual([false, true, false]);
    expect(r.summary).toEqual({ steps: 3, branches: 1, deadEnds: 1 });
    expect(summaryLine(r)).toBe("3 steps · 1 branch · 1 dead end");
    expect(summaryLine({ summary: { steps: 1, branches: 2, deadEnds: 0 } })).toBe("1 step · 2 branches · 0 dead ends");
  });

  it("says checking until the facts are in, n/a for a state the app doesn't have, and never calls an unread page a dead end", () => {
    const r = buildFlowReport({ doc, flow, dataStates: null, facts: { s1: { answered: true, links: [] } } });
    expect(r.complete).toBe(false);
    expect(r.steps[0]!.cells).toEqual({ loading: "checking", empty: "n/a", error: "checking" });
    expect(r.steps[0]!.states).toEqual({ loading: "loading", empty: null, error: "request-error" });
    expect(r.steps[1]!.live).toBe("checking");
    expect(r.steps.map((s) => s.deadEnd)).toEqual([true, false, false]);
    // A page that didn't answer: not checked, and no claim about its links.
    const dead = buildFlowReport({ doc, flow, dataStates: null, facts: { s1: { answered: false, links: [], offSystem: null } } });
    expect(dead.steps[0]!.live).toBe("unknown");
    expect(dead.steps[0]!.deadEnd).toBe(false);
    // A screen that itself shows a state has no column for that state.
    const own = buildFlowReport({
      doc: { ...doc, screens: doc.screens.map((s) => (s.id === "s1" ? { ...s, dataState: "empty" } : s)) },
      flow,
      dataStates: decl,
      facts,
    });
    expect(own.steps[0]!.cells.empty).toBe("n/a");
  });

  it("copies as Markdown: the summary, the table (cells escaped) and the branches", () => {
    const md = flowReportMarkdown(buildFlowReport({ doc, flow, dataStates: decl, facts, changedRoutes: ["/invoices"] }));
    expect(md.split("\n")).toEqual([
      "### Flow report: Pay an invoice",
      "",
      "3 steps · 1 branch · 1 dead end",
      "",
      "| Step | Live | Loading | Empty | Error | Off-system | Changed |",
      "| --- | --- | --- | --- | --- | --- | --- |",
      "| 1. Invoices | shown | missing | shown | shown | 2 | in this session |",
      "| 2. Invoice \\| 42 (dead end) | shown | missing | missing | not checked | 0 | — |",
      "| 3. Settings | shown | shown | missing | missing | not checked | — |",
      "",
      "_missing: the state renders the same as Live, so the app has no design for it. n/a: the app has no such state._",
      "",
      "- Step 1 also links to `/help`",
    ]);
  });

  it("is attached to the handoff only when the session touched the flow", () => {
    expect(flowTouched(doc, flow, ["/settings"])).toBe(true);
    expect(flowTouched(doc, flow, ["/help"])).toBe(false);
    expect(flowTouched(doc, flow, [])).toBe(false);
    const p = flowReportPayload(
      buildFlowReport({ doc, flow, dataStates: decl, facts: { ...facts, s3: { answered: true, links: [] } }, changedRoutes: ["/invoices"] }),
    );
    expect(p.name).toBe("Pay an invoice");
    expect(p.summary).toEqual({ steps: 3, branches: 1, deadEnds: 1 });
    expect(p.rows[0]).toEqual({
      step: "Invoices",
      live: "shown",
      loading: "missing",
      empty: "shown",
      error: "shown",
      offSystem: 2,
      changed: "in this session",
    });
    expect(p.rows[1]).toMatchObject({ step: "Invoice | 42", error: "not checked", deadEnd: true });
    // A cell still being checked is sent as not checked, never as a guess.
    expect(p.rows[2]).toMatchObject({ loading: "not checked", empty: "not checked", offSystem: null });
  });
});
