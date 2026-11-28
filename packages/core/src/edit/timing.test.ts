// Where an edit's time went (#1372): the pure arithmetic behind the Changes row and `inspa doctor --timings`.
import { describe, expect, it } from "vitest";
import {
  formatSeconds,
  formatTimingTable,
  inspaOverheadMs,
  modeLabel,
  parseEditTiming,
  sumTimings,
  timingParts,
  timingTotalMs,
  type EditTiming,
} from "./timing.js";

const agent: EditTiming = {
  queuedAt: "2026-11-11T10:00:00.000Z",
  mode: "scoped",
  model: "haiku",
  agentStartedMs: 120,
  firstToolMs: 2400,
  firstWriteMs: 9400,
  agentFinishedMs: 18000,
  doneMs: 18150,
  reloadMs: 18400,
};

const ms = (t: EditTiming) => Object.fromEntries(timingParts(t).map((p) => [p.key, p.ms]));

describe("edit timing (#1372)", () => {
  it("splits an agent edit into start, reading, writing and reload, which add up to the total", () => {
    expect(timingParts(agent).map((p) => p.label)).toEqual(["Start", "Reading", "Writing", "Reload"]);
    expect(ms(agent)).toEqual({ start: 2400, reading: 7000, writing: 8600, reload: 400 });
    expect(timingTotalMs(agent)).toBe(18400);
    expect(timingParts(agent).reduce((n, p) => n + p.ms, 0)).toBe(timingTotalMs(agent));
    expect(formatSeconds(timingTotalMs(agent))).toBe("18.4 s");
  });

  it("without a reload report, the last part is only Inspa recording the step", () => {
    const { reloadMs: _none, ...t } = agent;
    expect(ms(t)).toEqual({ start: 2400, reading: 7000, writing: 8600, reload: 150 });
    expect(timingTotalMs(t)).toBe(18150);
  });

  it("a reload seen while the agent still worked adds no time after it", () => {
    expect(ms({ ...agent, reloadMs: 9600 }).reload).toBe(150);
  });

  it("an edit that wrote without reading, and one that wrote nothing, collapse the missing parts to 0", () => {
    const { firstToolMs: _t, ...noRead } = agent;
    expect(ms(noRead)).toMatchObject({ start: 9400, reading: 0 });
    const { firstToolMs: _a, firstWriteMs: _b, ...nothing } = agent;
    expect(ms(nothing)).toEqual({ start: 18000, reading: 0, writing: 0, reload: 400 });
  });

  it("a direct edit is all Inspa: start to the write, then recording and reload", () => {
    const direct: EditTiming = { queuedAt: agent.queuedAt, mode: "direct", firstWriteMs: 12, doneMs: 40, reloadMs: 190 };
    expect(ms(direct)).toEqual({ start: 12, reading: 0, writing: 28, reload: 150 });
    expect(inspaOverheadMs(direct)).toBe(40);
  });

  it("Inspa's overhead is everything up to the recorded step except the agent's own run", () => {
    // 120 ms before the agent, 150 ms after it; the hot reload is the app's dev server, not Inspa.
    expect(inspaOverheadMs(agent)).toBe(270);
    const { doneMs: _d, ...running } = agent;
    expect(inspaOverheadMs(running)).toBeUndefined();
  });

  it("formats seconds with one decimal, and tiny times in milliseconds", () => {
    expect(formatSeconds(18400)).toBe("18.4 s");
    expect(formatSeconds(960)).toBe("1.0 s");
    expect(formatSeconds(140)).toBe("0.1 s");
    expect(formatSeconds(40)).toBe("40 ms");
    expect(formatSeconds(-1)).toBe("");
  });

  it("labels the mode, and says when the edit needed a wider search or ran on the warm agent", () => {
    expect(modeLabel({ mode: "scoped" })).toBe("Scoped");
    expect(modeLabel({ mode: "open", widened: true })).toBe("Open (needed a wider search)");
    expect(modeLabel({ mode: "scoped", warm: true })).toBe("Scoped, warm agent");
    expect(modeLabel({ mode: "direct" })).toBe("Direct");
  });

  it("parses a timing from untrusted JSON, dropping malformed fields and refusing a bad mode", () => {
    expect(parseEditTiming({ ...agent, firstToolMs: "soon", doneMs: -4, extra: 1, widened: true })).toEqual({
      queuedAt: agent.queuedAt,
      mode: "scoped",
      model: "haiku",
      agentStartedMs: 120,
      firstWriteMs: 9400,
      agentFinishedMs: 18000,
      reloadMs: 18400,
      widened: true,
    });
    expect(parseEditTiming({ queuedAt: agent.queuedAt, mode: "fast" })).toBeUndefined();
    expect(parseEditTiming({ mode: "open" })).toBeUndefined();
    expect(parseEditTiming(null)).toBeUndefined();
  });

  it("sums several timings part by part (the session's time per group)", () => {
    const sum = sumTimings([agent, agent]);
    expect(sum.count).toBe(2);
    expect(sum.totalMs).toBe(36800);
    expect(Object.fromEntries(sum.parts.map((p) => [p.key, p.ms]))).toEqual({ start: 4800, reading: 14000, writing: 17200, reload: 800 });
    expect(sumTimings([])).toMatchObject({ count: 0, totalMs: 0 });
  });

  it("prints the timings table: one row per edit with total, the four parts and Inspa's overhead", () => {
    const { reloadMs: _none, ...noReload } = agent;
    const table = formatTimingTable([
      { timing: { ...agent, mode: "open", widened: true, warm: true }, title: "make the header\nbigger" },
      { timing: noReload, title: "x".repeat(80) },
      { timing: { queuedAt: "2026-11-11T09:59:00.000Z", mode: "direct", firstWriteMs: 12, doneMs: 40 } },
    ]);
    const lines = table.split("\n");
    expect(lines[0]).toMatch(/^When\s+Mode\s+Model\s+Total\s+Start\s+Reading\s+Writing\s+Reload\s+Inspa\s+Change$/);
    expect(lines[2]).toMatch(/^2026-11-11 10:00:00Z\s+open\+wider warm\s+haiku\s+18\.4 s\s+2\.4 s\s+7\.0 s\s+8\.6 s\s+0\.4 s\s+0\.3 s\s+make the header bigger$/);
    // No reload reported: the part is marked, and the footnote says what it then is.
    expect(lines[3]).toMatch(/\s0\.1 s\*\s/);
    expect(lines[3]!.endsWith("x".repeat(48))).toBe(true);
    expect(lines[4]).toMatch(/^2026-11-11 09:59:00Z\s+direct\s+-\s+40 ms\s+12 ms\s+0 ms\s+28 ms\s+0 ms\*\s+40 ms$/);
    expect(table).toContain("* no hot reload was reported");
    expect(formatTimingTable([])).toMatch(/^No timed edits yet/);
  });
});
