// RN-3 the run inspector (C05): what it shows for a run, only what the run carried, and a draft file's plain version.
import { describe, expect, it } from "vitest";
import { runInspector } from "./inspector.js";
import { createRunsStore, type Run } from "./store.js";

const run = (extra: Partial<Run> = {}): Run => ({ id: "r1", prompt: "Overdue rows louder", state: "running", by: "me", at: 1000, ...extra });
const GIT_WORDS = /\b(merge|branch|commit|ref|pull|push|PR)\b/i;

describe("run inspector (RN-3, C05)", () => {
  it("shows the run's agent, file, state, plan, leash and cost", () => {
    const m = runInspector(
      run({
        agent: "Claude Code",
        file: "InvoiceTable.tsx",
        step: 2,
        parts: 3,
        cost: 0.04,
        leash: "Visual only",
        plan: { steps: ["Tint overdue rows", "Bold the amount"], files: [], components: [], tokens: [], questions: [] },
        changed: ["InvoiceTable.tsx"],
      }),
    );
    expect(m.title).toBe("Overdue rows louder");
    // A proposed plan waits on Run plan, so the run needs you.
    expect(m.src).toBe("Run · Claude Code · InvoiceTable.tsx · Needs you");
    expect(runInspector(run({ agent: "Claude Code" })).src).toBe("Run · Claude Code · Running");
    expect(m.plan).toEqual({ title: "Plan", count: "step 2 of 3", items: ["Tint overdue rows", "Bold the amount"] });
    expect(m.leash).toBe("Visual only");
    expect(m.agent).toBe("Claude Code");
    expect(m.cost).toBe("$0.04");
    expect(m.changed).toEqual(["InvoiceTable.tsx"]);
    expect(m.terminal).toBe(false);
  });

  it("calls the streamed log Steps, not a plan, and shows nothing it wasn't sent", () => {
    const m = runInspector(run({ state: "landed", log: ["Reading the table", "", "Editing the header"] }));
    expect(m.src).toBe("Run · Landed");
    expect(m.plan).toEqual({ title: "Steps", items: ["Reading the table", "Editing the header"] });
    for (const k of ["leash", "agent", "cost", "changed"] as const) expect(m[k]).toBeUndefined();
    expect(runInspector(run()).plan).toBeUndefined();
  });

  it("says Needs you for a run waiting on the designer", () => {
    expect(runInspector(run({ question: { id: "q", text: "Which colour?" } })).src).toBe("Run · Needs you");
  });

  it("shows the terminal only with I ship code on", () => {
    const r = run({ log: ["$ edit"] });
    expect(runInspector(r).terminal).toBe(false);
    expect(runInspector(r, { shipCode: true }).terminal).toBe(true);
    expect(runInspector(run(), { shipCode: true }).terminal).toBe(false);
  });

  it("a draft file's run names no file, step or cost, and shows no steps or terminal (SY-3)", () => {
    const m = runInspector(run({ agent: "fake", file: "a.tsx", step: 1, parts: 2, cost: 1, log: ["x"], changed: ["a.tsx"] }), { simple: true, shipCode: true });
    expect(m.src).toBe("Run · fake · Running");
    expect(m.plan).toBeUndefined();
    expect(m.cost).toBeUndefined();
    expect(m.changed).toBeUndefined();
    expect(m.terminal).toBe(false);
  });

  it("uses no git words", () => {
    for (const state of ["queued", "waiting", "running", "landing", "landed", "conflict", "failed", "stopped"] as const)
      expect(JSON.stringify(runInspector(run({ state, agent: "fake", leash: "Visual only" })))).not.toMatch(GIT_WORDS);
  });
});

describe("runs store: the run inspector", () => {
  it("opens on a run, closes, and closes when that run goes", () => {
    const store = createRunsStore();
    store.getState().add(run());
    store.getState().add(run({ id: "r2" }));
    expect(store.getState().inspecting).toBeNull();
    store.getState().inspect("r1");
    expect(store.getState().inspecting).toBe("r1");
    store.getState().remove("r2");
    expect(store.getState().inspecting).toBe("r1");
    store.getState().remove("r1");
    expect(store.getState().inspecting).toBeNull();
    store.getState().inspect("r2");
    store.getState().inspect(null);
    expect(store.getState().inspecting).toBeNull();
  });
});
