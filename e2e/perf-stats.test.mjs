// p95 for the speed budgets (#794), and the rules that keep a busy machine from failing them without loosening them (#1601).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { allowedMs, finalVerdict, fitness, median, NOT_MEASURED, p95, roundsVerdict } from "./perf-stats.mjs";

const range = (n) => Array.from({ length: n }, (_, i) => i + 1);

describe("e2e/perf-stats.mjs p95", () => {
  it("is the nearest-rank 95th percentile, not the maximum", () => {
    expect(p95(range(20))).toBe(19);
    expect(p95(range(40))).toBe(38);
    expect(p95(range(100))).toBe(95);
    // One slow outlier in 20 doesn't decide the result.
    expect(p95([...Array(19).fill(25), 230])).toBe(25);
    // Two in 20 do.
    expect(p95([...Array(18).fill(25), 230, 240])).toBe(230);
  });

  it("sorts, rounds to 0.1 ms and handles small inputs", () => {
    expect(p95([3.14159, 1, 2])).toBe(3.1);
    expect(p95([7])).toBe(7);
    expect(p95([])).toBe(0);
  });

  it("perf-budgets.json takes enough samples that p95 allows at least one outlier", () => {
    const { samples } = JSON.parse(readFileSync(new URL("./perf-budgets.json", import.meta.url), "utf8"));
    expect(Math.ceil(samples * 0.95)).toBeLessThan(samples);
  });
});

describe("e2e/perf-stats.mjs: a metric is the median of its rounds against the budget as written (#1601)", () => {
  it("is ok or over by the median of 3, and asks for a third round only when two disagree", () => {
    expect(median([5, 1, 9])).toBe(5);
    expect(median([])).toBe(0);
    expect(roundsVerdict([33], 50, 3)).toBe("again");
    expect(roundsVerdict([33, 34], 50, 3)).toBe("ok"); // the third cannot change the median's side
    expect(roundsVerdict([51, 52], 50, 3)).toBe("over");
    expect(roundsVerdict([33, 80], 50, 3)).toBe("again");
    expect(roundsVerdict([33, 80, 34], 50, 3)).toBe("ok"); // one noisy round does not fail it
    expect(roundsVerdict([51, 33, 52], 50, 3)).toBe("over"); // one lucky round does not pass it
    expect(roundsVerdict([50, 50], 50, 3)).toBe("ok"); // at the budget is within it
    expect(roundsVerdict([50.1, 50.1], 50, 3)).toBe("over");
  });

  it("gives the same verdict as measuring every round", () => {
    const sets = [
      [33, 34, 35],
      [51, 52, 53],
      [33, 80, 34],
      [51, 33, 52],
      [80, 33, 34],
      [33, 51, 52],
      [50, 50.1, 50],
      [50.1, 50, 50.1],
    ];
    for (const all of sets) {
      const taken = [];
      let v = "again";
      for (const value of all) {
        if (v !== "again") break;
        taken.push(value);
        v = roundsVerdict(taken, 50, 3);
      }
      expect(v, String(all)).toBe(median(all) <= 50 ? "ok" : "over");
    }
  });

  it("works for five rounds and for a metric that gets one", () => {
    expect(roundsVerdict([60, 60, 40, 40], 50, 5)).toBe("again");
    expect(roundsVerdict([60, 60, 40, 40, 40], 50, 5)).toBe("ok");
    expect(roundsVerdict([40, 40, 60, 60, 60], 50, 5)).toBe("over");
    expect(roundsVerdict([60], 50, 1)).toBe("over");
    expect(roundsVerdict([Infinity, Infinity], 50, 3)).toBe("over"); // rounds with no samples
  });

  const limits = { maxLoadPerCore: 1.5, maxBenchRatio: 1.3, reference: { benchMs: 40 } };

  it("the machine is fit by load per core and by the CPU benchmark, and says why when it is not", () => {
    expect(fitness({ loadPerCore: 0.4, benchMs: 41 }, limits)).toEqual({ fit: true, why: [] });
    expect(fitness({ loadPerCore: 1.5, benchMs: 52 }, limits).fit).toBe(true); // at the limits
    expect(fitness({ loadPerCore: 1.51, benchMs: 40 }, limits)).toEqual({ fit: false, why: ["load 1.51 per core (limit 1.5)"] });
    expect(fitness({ loadPerCore: 0.2, benchMs: 60 }, limits)).toEqual({ fit: false, why: ["CPU benchmark ×1.50 of the quiet reference (limit ×1.3)"] });
    expect(fitness({ loadPerCore: 6, benchMs: 90 }, limits).why).toHaveLength(2);
    expect(fitness({ loadPerCore: 0.2, benchMs: 20 }, limits).fit).toBe(true); // a faster machine is fit
  });

  it("over budget counts only on a fit machine; a busy machine never turns over into a pass", () => {
    const fit = { fit: true, why: [] };
    const busy = { fit: false, why: ["load 3.00 per core (limit 1.5)"] };
    expect(finalVerdict("over", [fit, fit, fit])).toBe("over");
    expect(finalVerdict("over", [fit, busy, fit])).toBe("unmeasured"); // busy at any reading
    expect(finalVerdict("over", [busy, busy, busy])).toBe("unmeasured");
    expect(finalVerdict("ok", [fit, fit])).toBe("ok");
    // Within the budget as written on a busy machine is a pass: load only makes things slower.
    expect(finalVerdict("ok", [busy, busy])).toBe("ok");
    for (const readings of [[fit], [busy], [fit, busy]]) expect(finalVerdict("over", readings)).not.toBe("ok");
  });

  it("perf-budgets.json: an odd number of rounds, a dated quiet reference, and the line the merge train looks for", () => {
    const config = JSON.parse(readFileSync(new URL("./perf-budgets.json", import.meta.url), "utf8"));
    expect([3, 5]).toContain(config.rounds);
    expect(config.fitness.reference.benchMs).toBeGreaterThan(0);
    expect(config.fitness.reference.recorded).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(config.fitness.reference.loadPerCore).toBeGreaterThanOrEqual(0);
    expect(config.fitness.maxLoadPerCore).toBeGreaterThan(0);
    expect(config.fitness.maxBenchRatio).toBeGreaterThan(1);
    // Nothing in the file can scale a budget; the one allowance is CI's 20% runner-noise tolerance (#4).
    expect(JSON.stringify(config)).not.toMatch(/"(scale|factor|maxFactor|calibration)"/);
    expect(config.tolerance).toBeGreaterThanOrEqual(0);
    expect(config.tolerance).toBeLessThanOrEqual(0.2);
    expect(NOT_MEASURED).toBe("perf not measured: machine busy");
  });

  it("no perf spec retries, and none scales its budget", () => {
    // canvas-perf.spec.ts measured the classic shell's canvas and was deleted with it (#312).
    for (const spec of ["perf", "startup-perf"]) {
      const text = readFileSync(new URL(`./${spec}.spec.ts`, import.meta.url), "utf8");
      expect(text, spec).toContain("test.describe.configure({ retries: 0 });");
      expect(text, spec).toContain('from "./perf-fitness"');
    }
  });
});

describe("e2e/perf-stats.mjs allowedMs: the line a CI run fails at (#4)", () => {
  it("is the budget plus slack, plus the tolerance of that, rounded to 0.1 ms", () => {
    expect(allowedMs(16)).toBe(16);
    expect(allowedMs(16, 0, 0.2)).toBe(19.2);
    expect(allowedMs(100, 0, 0.2)).toBe(120);
    expect(allowedMs(16, 1, 0.2)).toBe(20.4);
  });

  // `written`, `agentSign`, `frame40`, `hover` and `preview` went with the classic editor in #885 (perf-budgets.json).
  it("the architecture budget still measured is enforced as written since main's baseline (#180): dev server to canvas 5 s", () => {
    const { budgets } = JSON.parse(readFileSync(new URL("./perf-budgets.json", import.meta.url), "utf8"));
    expect(budgets.devToCanvas).toMatchObject({ p95: 5000 });
    expect(budgets.devToCanvas.enforce).not.toBe(false);
  });

  it("SY-6's budgets (#416) are in perf-budgets.json as the master doc writes them: any click 100 ms, long tasks < 50 ms, daemon start < 1 s, 40 frames with 8 live at 60 fps", () => {
    const { budgets } = JSON.parse(readFileSync(new URL("./perf-budgets.json", import.meta.url), "utf8"));
    expect(budgets.daemonStart).toMatchObject({ p95: 1000 });
    // 60 fps: a 16 ms frame with 1 ms of vsync slack; and no task over 50 ms.
    expect(budgets.frame40x8).toMatchObject({ p95: 16, slack: 1 });
    expect(budgets.longTask40x8).toMatchObject({ p95: 50 });
    // "First frame after opening Ledgerly: 1.5 s" (SY-6, SH-6).
    expect(budgets.firstFrame).toMatchObject({ p95: 1500 });
    // The same SY-6 rows on the editor, as written: hover 16 ms and 1 frame, click 100, no task over 50.
    expect(budgets.hoverV2).toMatchObject({ p95: 16 });
    expect(budgets.hoverFramesV2).toMatchObject({ p95: 1, unit: "frames" });
    expect(budgets.clickV2).toMatchObject({ p95: 100 });
    expect(budgets.longTaskV2).toMatchObject({ p95: 50 });
    // "Composer suggestions after a key: < 50 ms" (SY-6, E10 CM-11), on the new editor's composer.
    expect(budgets.composerSuggest).toMatchObject({ p95: 50 });
    // "Teammate cursor, end to end: 150 ms" (SY-6, E13 PP-1), through the presence relay and a fake Cloud room.
    expect(budgets.teammateCursor).toMatchObject({ p95: 150 });
  });

  it("ARCH-Target's edit and agent budgets are rebuilt on the editor (#1414): visible 100 ms, written 300 ms, first agent sign 1 s", () => {
    const { budgets } = JSON.parse(readFileSync(new URL("./perf-budgets.json", import.meta.url), "utf8"));
    expect(budgets.editVisible).toMatchObject({ p95: 100 });
    expect(budgets.written).toMatchObject({ p95: 300 });
    expect(budgets.agentSign).toMatchObject({ p95: 1000 });
  });

  // A metric reported only names the ticket that flips it to enforced once main's perf runs give it a baseline (#180).
  const REPORTED_ONLY = {
    // SY-6 "pan and zoom, 40 frames, 8 live: 60 fps": reported only since #885 drew every found link; #886 brings both back.
    frame40x8: 886,
    longTask40x8: 886,
    // SY-6 "first frame after opening Ledgerly: 1.5 s" and SH-6's skeleton, on a cold start (#1454): 6+ s of white
    // boxes on main until the editor's fix (#1419) lands; enforced once ten main perf runs after it fit (firstFrameCold may
    // also need the shots sooner, perf-budgets.json says why).
    firstFrameCold: 1419,
    whiteBoxCold: 1419,
    // ARCH-Target "direct edit written to the file ≤ 300 ms", "direct edit visible (optimistic) ≤ 100 ms" and "first
    // sign an agent is working ≤ 1 s" (SY-6 "agent shows its plan or first step: 1 s"), rebuilt on the editor in #1414:
    // reported only until main's perf runs give them a baseline.
    written: 1414,
    editVisible: 1414,
    agentSign: 1414,
    // SY-6 "no main-thread task during hover, drag or camera: < 50 ms": over in 25 of 96 perf jobs (#1414's baseline).
    longTaskV2: 1431,
  };

  it("composer suggestions and the teammate cursor gate merges since #1414's baseline (SY-6: < 50 ms, 150 ms)", () => {
    const { budgets } = JSON.parse(readFileSync(new URL("./perf-budgets.json", import.meta.url), "utf8"));
    expect(budgets.composerSuggest.enforce).not.toBe(false);
    expect(budgets.teammateCursor.enforce).not.toBe(false);
  });

  it("every reported-only row's $comment names the ticket that makes it enforced", () => {
    const { budgets } = JSON.parse(readFileSync(new URL("./perf-budgets.json", import.meta.url), "utf8"));
    for (const [key, ticket] of Object.entries(REPORTED_ONLY)) expect(budgets[key].$comment, key).toContain(`#${ticket}`);
  });

  it("every budget in perf-budgets.json is enforced, except the ones reported only with a follow-up ticket (#180, #416)", () => {
    const { budgets } = JSON.parse(readFileSync(new URL("./perf-budgets.json", import.meta.url), "utf8"));
    expect(Object.keys(budgets).filter((key) => budgets[key].enforce === false)).toEqual(Object.keys(REPORTED_ONLY));
  });
});
