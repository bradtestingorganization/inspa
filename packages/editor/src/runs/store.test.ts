import { describe, expect, it } from "vitest";
import { createRunsStore, LANDED_SHOWN_MS, pillCounts, pillParts, pillShown, runGroups, runMeta, STATE_WORD, type Run } from "./store.js";

const run = (id: string, state: Run["state"], extra: Partial<Run> = {}): Run => ({ id, prompt: `prompt ${id}`, state, by: "me", at: 1000, ...extra });

describe("runs pill (RN-1)", () => {
  it("counts by state with needs you always last", () => {
    const runs = [run("a", "running", { needs: { kind: "approval", id: "h", reasons: ["behaviour"] } }), run("b", "running"), run("c", "running")];
    const c = pillCounts({ runs, paused: false }, 2000);
    expect(pillParts(c).map((p) => p.text)).toEqual(["2 running", "1 needs you"]);
  });
  it("says queued and paused", () => {
    expect(pillParts(pillCounts({ runs: [run("a", "queued")], paused: true }, 0)).map((p) => p.text)).toEqual(["1 queued, paused"]);
  });
  it("shows landed for 10 s, then hides", () => {
    const runs = [run("a", "landed", { endedAt: 5000 })];
    expect(pillParts(pillCounts({ runs, paused: false }, 6000)).map((p) => p.text)).toEqual(["✓ 1 landed"]);
    const later = pillCounts({ runs, paused: false }, 5000 + LANDED_SHOWN_MS + 1);
    expect(pillShown(later)).toBe(false);
  });
  it("shows failures", () => {
    expect(pillParts(pillCounts({ runs: [run("a", "failed", { endedAt: 1 })], paused: false }, 2)).map((p) => p.text)).toEqual(["! 1 failed"]);
  });
});

describe("run card Edit (RN-3)", () => {
  it("changes a queued run's prompt, trimmed, and nothing else", () => {
    const store = createRunsStore({ runs: [run("a", "running"), run("b", "queued"), run("c", "queued")] });
    store.getState().rename("b", "  Denser stat cards, 8 px gaps ");
    expect(store.getState().runs.map((r) => r.prompt)).toEqual(["prompt a", "Denser stat cards, 8 px gaps", "prompt c"]);
    expect(store.getState().runs.map((r) => r.id)).toEqual(["a", "b", "c"]);
  });
  it("leaves a run that has started, and an empty prompt, alone", () => {
    const store = createRunsStore({ runs: [run("a", "running"), run("b", "queued")] });
    const before = store.getState().runs;
    store.getState().rename("a", "new words");
    store.getState().rename("b", "   ");
    store.getState().rename("missing", "new words");
    expect(store.getState().runs).toBe(before);
  });
});

describe("runs tray (RN-2)", () => {
  it("groups runs and filters to mine", () => {
    const now = Date.now();
    const runs = [
      run("a", "running", { at: now }),
      run("b", "queued", { at: now, by: "maya" }),
      run("c", "landed", { at: now, endedAt: now }),
      run("d", "running", { at: now, needs: { kind: "approval", id: "h", reasons: ["behaviour"] } }),
      run("e", "stopped", { at: now, endedAt: now + 1 }),
    ];
    const g = runGroups(runs, "everyone", "me", now);
    expect([g.needs, g.running, g.queued, g.ended].map((x) => x.map((r) => r.id))).toEqual([["d"], ["a"], ["b"], ["e", "c"]]);
    expect(runGroups(runs, "mine", "me", now).queued).toEqual([]);
  });
  it("reorders queued runs by drag", () => {
    const s = createRunsStore({ runs: [run("a", "running"), run("b", "queued"), run("c", "queued"), run("d", "queued")] });
    s.getState().reorder("d", "b");
    expect(s.getState().runs.map((r) => r.id)).toEqual(["a", "d", "b", "c"]);
    s.getState().reorder("d", "c");
    expect(s.getState().runs.map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
    s.getState().reorder("a", "b"); // a running run doesn't move
    expect(s.getState().runs.map((r) => r.id)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("run cards (RN-3)", () => {
  it("shows only what is known, and no git words", () => {
    expect(runMeta(run("a", "running"), "me")).toBe("You");
    expect(runMeta(run("a", "running", { agent: "Claude Code", file: "InvoiceTable.tsx", step: 2, parts: 3 }), "me")).toBe(
      "You · Claude Code · InvoiceTable.tsx · step 2 of 3",
    );
    expect(Object.values(STATE_WORD).join(" ")).not.toMatch(/merge|branch|commit|\bref\b|pull|push/i);
  });
});
