/** Chain editing (#207): history steps and the ~4 KB cap. The agent prompt's history block is tested in core (edit/history.test.ts). */
import { describe, expect, it } from "vitest";
import type { EditHistoryStep } from "./adapter.js";
import { capHistory, EditHistory, historyStep, historyStepSize, MAX_HISTORY_BYTES } from "./history.js";

const step = (n: number, diffBytes = 100): EditHistoryStep => ({
  prompt: `step ${n}`,
  src: `src/App.tsx:${n}:5`,
  component: "App",
  files: ["src/App.tsx"],
  summary: `did ${n}`,
  ...(diffBytes ? { diff: "+".repeat(diffBytes) } : {}),
});

describe("capHistory", () => {
  it("keeps everything that fits, newest first, unchanged", () => {
    const steps = [step(2), step(1)];
    expect(capHistory(steps)).toEqual(steps);
  });

  it("enforces the total byte cap, trimming the diff that doesn't fit and dropping older steps", () => {
    const steps = Array.from({ length: 10 }, (_, i) => step(10 - i, 1500)); // ~15 KB
    const out = capHistory(steps);
    const total = out.reduce((n, s) => n + historyStepSize(s), 0);
    expect(total).toBeLessThanOrEqual(MAX_HISTORY_BYTES);
    expect(out[0]).toEqual(steps[0]); // the newest step is whole
    expect(out.map((s) => s.prompt)).toEqual(steps.slice(0, out.length).map((s) => s.prompt));
    expect(out.length).toBeLessThan(steps.length);
    expect(out.some((s) => s.diff?.endsWith("(diff trimmed)"))).toBe(true);
  });

  it("drops a step whose text alone doesn't fit, and every older one", () => {
    const big = { ...step(3, 0), prompt: "x".repeat(200) };
    expect(capHistory([step(4, 0), big, step(2, 0)], historyStepSize(step(4, 0)) + 50)).toEqual([step(4, 0)]);
  });

  it("counts UTF-8 bytes, not characters", () => {
    const out = capHistory([{ prompt: "p", files: [], diff: "é".repeat(3000) }], 1000);
    expect(historyStepSize(out[0]!)).toBeLessThanOrEqual(1000);
  });
});

describe("historyStep / EditHistory", () => {
  it("builds a step from a finished edit, with the diffs joined per file", () => {
    const s = historyStep({
      prompt: "  bigger  ",
      src: "src/App.tsx:7:7",
      component: "App",
      files: ["src/App.tsx"],
      summary: "Made it bigger",
      diffs: [{ file: "src/App.tsx", status: "modified", diff: "@@ -1 +1 @@\n-a\n+b\n", added: 1, removed: 1 }],
    });
    expect(s).toEqual({
      prompt: "bigger",
      src: "src/App.tsx:7:7",
      component: "App",
      files: ["src/App.tsx"],
      summary: "Made it bigger",
      diff: "--- src/App.tsx\n@@ -1 +1 @@\n-a\n+b",
    });
  });

  it("returns newest first, forgets undone steps, and starts fresh", () => {
    const h = new EditHistory(3);
    for (const n of [1, 2, 3, 4]) h.add(step(n));
    expect(h.forAgent().map((s) => s.prompt)).toEqual(["step 4", "step 3", "step 2"]);
    expect(h.pop()?.prompt).toBe("step 4");
    expect(h.last()?.prompt).toBe("step 3");
    h.clear();
    expect(h.size).toBe(0);
    expect(h.forAgent()).toEqual([]);
  });
});
