/** Start, broken down (#1701): `startParts`, what is kept from a saved timing, and the second table of `doctor --timings`. */
import { describe, expect, it } from "vitest";
import { formatTimingTable, parseEditTiming, parseStartDetail, startParts, timingParts, type EditTiming } from "./timing.js";

const base: EditTiming = {
  queuedAt: "2026-11-16T10:00:00.000Z",
  mode: "scoped",
  model: "haiku",
  agentStartedMs: 400,
  agentReadyMs: 1500,
  firstOutputMs: 6200,
  firstToolMs: 7900,
  firstWriteMs: 11_300,
  agentFinishedMs: 13_300,
  doneMs: 14_700,
};
const ms = (t: EditTiming) => Object.fromEntries((startParts(t) ?? []).map((p) => [p.key, p.ms]));

describe("startParts (#1701)", () => {
  it("splits Start at the stamps, and the four parts add up to Start", () => {
    expect(ms(base)).toEqual({ setup: 400, agent: 1100, answer: 4700, tool: 1700 });
    const sum = startParts(base)!.reduce((n, p) => n + (p.ms ?? 0), 0);
    expect(sum).toBe(timingParts(base)[0]!.ms);
    expect(startParts(base)!.map((p) => p.label)).toEqual(["Setup", "Agent start", "First answer", "To tool"]);
  });

  it("a missing stamp leaves the parts on either side of it unknown, never a guess", () => {
    const { agentReadyMs: _r, ...noReady } = base;
    expect(ms(noReady)).toEqual({ setup: 400, agent: undefined, answer: undefined, tool: 1700 });
    const { firstOutputMs: _o, ...noOutput } = base;
    expect(ms(noOutput)).toEqual({ setup: 400, agent: 1100, answer: undefined, tool: undefined });
  });

  it("an agent that made no tool call: Start runs to its finish, and so does the last part, marked, so the four still add up", () => {
    const { firstToolMs: _t, firstWriteMs: _w, ...noTool } = base;
    const parts = startParts(noTool)!;
    expect(timingParts(noTool)[0]!.ms).toBe(13_300); // no tool call and no write: Start is the whole run
    expect(parts.map((p) => p.ms)).toEqual([400, 1100, 4700, 7100]);
    expect(parts.reduce((n, p) => n + p.ms!, 0)).toBe(13_300);
    expect(parts.map((p) => p.noTool ?? false)).toEqual([false, false, false, true]);
    expect(startParts(base)!.some((p) => p.noTool)).toBe(false);
    const text = formatTimingTable([{ timing: noTool, title: "slightly darker", unchanged: true }, { timing: base, title: "slightly larger" }]);
    const rows = text.slice(text.indexOf("Start, broken down")).split("\n").filter((l) => /^2026-/.test(l));
    expect(rows[0]).toMatch(/13\.3 s\s+0\.4 s\s+1\.1 s\s+4\.7 s\s+7\.1 s\+\s/);
    expect(rows[1]).toMatch(/7\.9 s\s+0\.4 s\s+1\.1 s\s+4\.7 s\s+1\.7 s\s/);
    expect(text).toContain("+ the agent made no tool call in that edit");
    expect(formatTimingTable([{ timing: base }])).not.toContain("made no tool call");
  });

  it("an edit whose agent sent no marks has no breakdown at all", () => {
    const { agentReadyMs: _r, firstOutputMs: _o, ...plain } = base;
    expect(startParts(plain)).toBeUndefined();
    expect(startParts({ queuedAt: base.queuedAt, mode: "direct", firstWriteMs: 30, doneMs: 90 })).toBeUndefined();
  });

  it("stamps out of order are held inside Start instead of going negative", () => {
    const odd = { ...base, agentReadyMs: 9000, firstOutputMs: 100 };
    for (const p of startParts(odd)!) expect(p.ms).toBeGreaterThanOrEqual(0);
    expect(startParts(odd)!.reduce((n, p) => n + (p.ms ?? 0), 0)).toBe(7900);
  });
});

describe("a saved timing (#1701)", () => {
  it("keeps the new stamps and the start detail, and drops what is malformed", () => {
    const parsed = parseEditTiming({
      ...base,
      warm: true,
      start: { session: "0f3a9c2e", turn: 2, promptChars: 640, contextTokens: 18_312, cacheReadTokens: 18_000, requestMs: 410, ttftMs: 2300, files: 1, bogus: 7, apiMs: -3 },
    });
    expect(parsed).toMatchObject({ agentReadyMs: 1500, firstOutputMs: 6200, warm: true });
    expect(parsed!.start).toEqual({ session: "0f3a9c2e", turn: 2, promptChars: 640, contextTokens: 18_312, cacheReadTokens: 18_000, requestMs: 410, ttftMs: 2300, files: 1 });
    expect(parseStartDetail({ session: "../../etc", turn: "2" })).toBeUndefined();
    expect(parseStartDetail("nope")).toBeUndefined();
    expect(parseEditTiming({ ...base, agentReadyMs: "soon", start: {} })).not.toHaveProperty("agentReadyMs");
    expect(parseEditTiming({ ...base, start: {} })).not.toHaveProperty("start");
  });
});

describe("inspa doctor --timings: the Start table (#1701)", () => {
  const warm1: EditTiming = { ...base, warm: true, start: { session: "0f3a9c2e", turn: 1, promptChars: 3100, contextTokens: 21_000, cacheReadTokens: 0, requestMs: 410, ttftMs: 2300 } };
  const warm2: EditTiming = { ...base, queuedAt: "2026-11-16T10:01:00.000Z", warm: true, agentReadyMs: 420, start: { session: "0f3a9c2e", turn: 2, promptChars: 640, contextTokens: 22_500, cacheReadTokens: 21_000 } };
  const { agentReadyMs: _r, firstOutputMs: _o, ...old } = { ...base, queuedAt: "2026-11-15T09:00:00.000Z" };

  it("lists the edits whose agent reported its start, with the session, the turn and what was cached", () => {
    const text = formatTimingTable([{ timing: warm2, title: "a little bolder" }, { timing: warm1, title: "slightly larger" }, { timing: old, title: "an older edit" }]);
    expect(text).toContain("Start, broken down");
    const rows = text.slice(text.indexOf("Start, broken down")).split("\n").filter((l) => /^2026-/.test(l));
    expect(rows).toHaveLength(2); // the older edit has no breakdown: it is only in the first table
    expect(rows[0]).toMatch(/0f3a9c2e warm\s+2\s+640\s+22500\s+21000\s+-\s+-$/);
    expect(rows[1]).toMatch(/7\.9 s\s+0\.4 s\s+1\.1 s\s+4\.7 s\s+1\.7 s\s+0f3a9c2e warm\s+1\s+3100\s+21000\s+0\s+0\.4 s\s+2\.3 s$/);
    expect(text).toContain("the same session with a rising turn is one agent");
  });

  it("is left out when no edit has a breakdown, and the first table is unchanged in shape", () => {
    const text = formatTimingTable([{ timing: old, title: "an older edit" }]);
    expect(text).not.toContain("Start, broken down");
    expect(text.split("\n")[0]).toMatch(/^When\s+Mode\s+Model\s+Total\s+Start\s+Reading\s+Writing\s+Reload\s+Inspa\s+Change$/);
  });

  it("marks an edit that changed no file, and says why a hot reload may never be reported", () => {
    const { firstWriteMs: _w, ...none } = base;
    const text = formatTimingTable([{ timing: none, title: "slightly darker", unchanged: true }]);
    expect(text).toMatch(/\(no file changed\) slightly darker/);
    expect(text).toContain("an app opened without the plugin");
  });
});
