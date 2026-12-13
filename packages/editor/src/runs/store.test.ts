import { describe, expect, it } from "vitest";
import {
  createRunsStore,
  keepOptions,
  keptCount,
  lineStatus,
  lineWord,
  needsYou,
  optionsDecided,
  MAX_LINES,
  runGroups,
  runMeta,
  segments,
  stackOf,
  STATE_WORD,
  summaryText,
  type Run,
} from "./store.js";

const run = (id: string, state: Run["state"], extra: Partial<Run> = {}): Run => ({ id, prompt: `prompt ${id}`, state, by: "me", at: 1000, ...extra });
const NEEDS = { kind: "approval" as const, id: "h", reasons: ["behaviour" as const] };

// T-RN-01 (master doc › V3-09 Runs, RN-1, MO-RN-5, MO-RN-8, MO-RN-11): the run stack's order and its fold.
describe("T-RN-01 the run stack", () => {
  it("orders needs you, landed (for its 4 s), running newest first, queued", () => {
    const runs = [
      run("old", "running", { at: 1 }),
      run("q1", "queued", { at: 2 }),
      run("new", "running", { at: 5 }),
      run("q2", "queued", { at: 3 }),
      run("done", "landed", { at: 4, endedAt: 9 }),
      run("gone", "landed", { at: 0, endedAt: 2 }),
    ];
    // "gone" landed earlier and its 4 s are over: it is not in the set of ended lines still showing.
    const s = stackOf(runs, new Set(["done"]));
    // Over three lines: folded, with the summary's counts.
    expect(s.folded).toBe(true);
    expect(s.counts).toEqual({ total: 5, needs: 0, failed: 0, working: 2, queued: 2, landed: 1 });
    expect(s.all.map((r) => r.id)).toEqual(["done", "new", "old", "q1", "q2"]);
  });

  it("a run needing you is first even when it is the oldest; a failure leads with it", () => {
    const runs = [run("a", "running", { at: 1, needs: NEEDS }), run("b", "running", { at: 2 }), run("c", "failed", { at: 3, endedAt: 4 })];
    const s = stackOf(runs, new Set());
    expect(s.all.map((r) => r.id)).toEqual(["a", "c", "b"]);
    expect(s.folded).toBe(false);
    expect(s.all).toHaveLength(3);
  });

  it("folds only over three lines, and the summary says what is there", () => {
    expect(MAX_LINES).toBe(3);
    const four = [run("a", "running", { needs: NEEDS }), run("b", "running"), run("c", "running"), run("d", "running"), run("e", "queued")];
    const s = stackOf(four, new Set());
    expect(s.folded).toBe(true);
    expect(summaryText(s.counts)).toBe("5 runs · 1 needs you · 3 working · 1 queued");
    expect(summaryText({ total: 4, needs: 0, failed: 1, working: 2, queued: 0, landed: 1 })).toBe("4 runs · 1 failed · 2 working · 1 landed");
  });

  it("filters to mine", () => {
    const runs = [run("a", "running"), run("b", "running", { by: "maya" })];
    expect(stackOf(runs, new Set(), "mine", "me").all.map((r) => r.id)).toEqual(["a"]);
  });

  it("each line's status and the word its name starts with", () => {
    expect(lineStatus(run("a", "running", { needs: NEEDS }))).toBe("need");
    expect(lineStatus(run("a", "running"))).toBe("running");
    expect(lineStatus(run("a", "waiting"))).toBe("running");
    expect(lineStatus(run("a", "queued"))).toBe("queued");
    expect(lineStatus(run("a", "landed"))).toBe("landed");
    expect(lineStatus(run("a", "stopped"))).toBe("stopped");
    expect(lineStatus(run("a", "failed"))).toBe("failed");
    expect(lineWord(run("a", "running", { step: 2, parts: 3 }))).toBe("Working, step 2 of 3");
    expect(lineWord(run("a", "running"))).toBe("Working");
    expect(lineWord(run("a", "running", { step: 2, parts: 3 }), true)).toBe("Working…");
    expect(lineWord(run("a", "running", { needs: NEEDS }))).toBe("Needs you");
    expect(lineWord(run("a", "queued"))).toBe("Queued");
    expect(lineWord(run("a", "landed"))).toBe("Landed");
    expect(lineWord(run("a", "stopped"))).toBe("Stopped");
    expect(lineWord(run("a", "failed"))).toBe("Didn't land");
  });

  it("step segments: done, active, pending; none for a draft file or an unknown count (RN-3, SY-3)", () => {
    expect(segments(run("a", "running", { step: 2, parts: 3 }))).toEqual(["done", "active", "pending"]);
    expect(segments(run("a", "landed", { step: 3, parts: 3 }))).toEqual(["done", "done", "done"]);
    expect(segments(run("a", "running", { step: 2, parts: 3 }), true)).toEqual([]);
    expect(segments(run("a", "running"))).toEqual([]);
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

describe("Landed today and the queue (RN-2, in the expanded stack)", () => {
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

describe("#1732 options runs settle: one transition for picked and kept all", () => {
  const items = [
    { id: "a", letter: "A", frameId: "option-a" },
    { id: "b", letter: "B", frameId: "option-b" },
    { id: "c", letter: "C", frameId: "option-c", failed: "timed out" },
    { id: "d", letter: "D", frameId: "option-d" },
  ];
  const waiting = run("x", "running", { options: { items } });

  it("waits on the designer until picked or kept", () => {
    expect(optionsDecided(waiting)).toBeNull();
    expect(needsYou(waiting)).toBe(true);
    expect(lineStatus(waiting)).toBe("need");
    const picked = { ...waiting, state: "landed" as const, options: { items, picked: "b" } };
    expect(optionsDecided(picked)).toBe("picked");
    expect(needsYou(picked)).toBe(false);
    expect(lineStatus(picked)).toBe("landed");
    expect(lineWord(picked)).toBe("Landed");
  });

  it("Keep all settles it: kept, ended, done, and the line reads Kept N options", () => {
    const patch = keepOptions(waiting, 5000);
    expect(patch).toMatchObject({ state: "stopped", endedAt: 5000, options: { kept: true, busy: false } });
    const kept = { ...waiting, ...patch };
    expect(optionsDecided(kept)).toBe("kept");
    expect(needsYou(kept)).toBe(false);
    expect(lineStatus(kept)).toBe("landed");
    expect(keptCount(kept)).toBe(3);
    expect(lineWord(kept)).toBe("Kept 3 options");
    // Settling twice, or a picked run, changes nothing.
    expect(keepOptions(kept)).toEqual({});
    expect(keepOptions({ ...waiting, options: { items, picked: "a" } })).toEqual({});
  });

  it("goes in the ended lines (the usual 4 s), not the needs-you ones", () => {
    const kept = { ...waiting, ...keepOptions(waiting, 5000) };
    expect(stackOf([kept], new Set(["x"])).counts).toMatchObject({ needs: 0, landed: 1 });
    expect(stackOf([kept], new Set()).all).toHaveLength(0);
  });
});
