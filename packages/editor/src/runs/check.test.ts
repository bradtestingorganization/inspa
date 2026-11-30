import type { CheckResult, StepCheck } from "@inspa/protocol";
import { StepCheckSchema } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { checkRows, checkWord, findingsLine, handoffScore, scoreMiss, scoreText, stepScoreChip, sumScores } from "./check.js";

const score = (tokens: number, raw: number) => ({ tokens, components: 0, raw, share: tokens + raw ? tokens / (tokens + raw) : undefined });
const result = (attempt: 1 | 2, findings: CheckResult["findings"], s = score(4, 0)): CheckResult => ({
  attempt,
  passed: !findings.some((f) => f.blocking),
  findings,
  rendered: true,
  score: s,
  durationMs: 900,
});
const offToken = { kind: "off-token" as const, message: "#d92d20 is not a token; use --color-danger", value: "#d92d20", blocking: true };
const contrast = { kind: "contrast" as const, message: "Grey on white is 3.1:1", blocking: false };

describe("check pass rows (RN-11)", () => {
  it("passes first time: Edited, then Check with the on-system score", () => {
    const check: StepCheck = StepCheckSchema.parse({ result: result(1, []), retried: false, marked: false });
    expect(checkRows(check, "InvoiceTable.tsx")).toEqual([
      { n: 1, verb: "Edited", text: "InvoiceTable.tsx" },
      { n: 2, verb: "Check", text: "Nothing found in the rendered frames", result: { text: "On-system 100%", ok: true } },
    ]);
    expect(checkWord(check)).toBe("Checked");
  });

  it("a failed first look: Edited, Check (issues), Retry 1, Check again; retried at most once", () => {
    const check = StepCheckSchema.parse({
      first: result(1, [offToken, offToken, contrast], score(2, 2)),
      result: result(2, [contrast]),
      retried: true,
      marked: false,
    });
    const rows = checkRows(check);
    expect(rows.map((r) => r.verb)).toEqual(["Edited", "Check", "Retry 1", "Check"]);
    expect(rows[1]).toMatchObject({ text: "2 off-token values, 1 contrast issue", result: { text: "2 issues", ok: false } });
    expect(rows[2]).toMatchObject({ retry: true });
    expect(rows[3]).toMatchObject({ text: "1 contrast issue", result: { text: "On-system 100%", ok: true } });
  });

  it("lands still failing: Needs a look", () => {
    const check = StepCheckSchema.parse({ first: result(1, [offToken]), result: result(2, [offToken], score(3, 1)), retried: true, marked: true });
    expect(checkWord(check)).toBe("Needs a look");
    expect(checkRows(check)[3]).toMatchObject({ result: { text: "1 issue", ok: false } });
  });

  it("says how many findings were left out", () => {
    expect(findingsLine({ ...result(1, [contrast]), more: 3 })).toBe("1 contrast issue, 3 more");
    expect(findingsLine({ ...result(1, []), rendered: false })).toBe("Nothing found in the change");
  });
});

describe("on-system score (RN-12)", () => {
  it("is a percentage, a miss under 100%, and nothing when no values changed", () => {
    expect(scoreText(score(9, 1))).toBe("On-system 90%");
    expect(scoreMiss(score(9, 1))).toBe(true);
    expect(scoreMiss(score(3, 0))).toBe(false);
    expect(scoreText({ tokens: 0, components: 0, raw: 0 })).toBeNull();
    expect(scoreText(undefined)).toBeNull();
  });
});

describe("on-system score in History and Send to dev (RN-12)", () => {
  const passed = (s: ReturnType<typeof score>) => StepCheckSchema.parse({ result: result(1, [], s), retried: false, marked: false });
  const marked = (s: ReturnType<typeof score>) =>
    StepCheckSchema.parse({ first: result(1, [offToken]), result: result(2, [offToken], s), retried: true, marked: true });

  it("a step: its score, a miss under 100% or when marked; a draft file says Checked or Needs a look", () => {
    expect(stepScoreChip(passed(score(4, 0)), false)).toEqual({ text: "On-system 100%", miss: false, title: "Checked" });
    expect(stepScoreChip(passed(score(3, 1)), false)).toEqual({ text: "On-system 75%", miss: true, title: "Checked" });
    expect(stepScoreChip(marked(score(4, 0)), false)).toEqual({ text: "On-system 100%", miss: true, title: "Needs a look" });
    expect(stepScoreChip(passed(score(3, 1)), true)).toEqual({ text: "Checked", miss: false });
    expect(stepScoreChip(marked(score(3, 1)), true)).toEqual({ text: "Needs a look", miss: true });
  });

  it("a step with nothing to score: Needs a look when marked, else nothing; an unchecked step shows nothing", () => {
    expect(stepScoreChip(passed(score(0, 0)), false)).toBeNull();
    expect(stepScoreChip(marked(score(0, 0)), false)).toEqual({ text: "Needs a look", miss: true });
    expect(stepScoreChip(undefined, false)).toBeNull();
  });

  it("sums counts, never averages shares: 3 of 4 and 1 of 1 is 80%, not 87.5%", () => {
    expect(sumScores([score(3, 1), score(1, 0)])).toEqual({ tokens: 4, components: 0, raw: 1, share: 0.8 });
    expect(sumScores([score(0, 0)])).toEqual({ tokens: 0, components: 0, raw: 0 });
  });

  it("Send to dev: the ticked steps' summed score, how many were checked and how many need a look", () => {
    expect(handoffScore([passed(score(3, 1)), undefined, passed(score(1, 0))], false)).toEqual({
      chip: { text: "On-system 80%", miss: true, title: "Checked" },
      line: "2 checked steps",
    });
    expect(handoffScore([passed(score(2, 0)), marked(score(2, 0))], false)).toEqual({
      chip: { text: "On-system 100%", miss: true, title: "Needs a look" },
      line: "2 checked steps · 1 needs a look",
    });
    expect(handoffScore([passed(score(3, 1))], true)).toEqual({ chip: { text: "Checked", miss: false }, line: "1 checked step" });
    expect(handoffScore([undefined], false)).toBeNull();
    expect(handoffScore([], false)).toBeNull();
  });
});
