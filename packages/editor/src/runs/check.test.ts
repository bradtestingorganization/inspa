import type { CheckResult, StepCheck } from "@inspa/protocol";
import { StepCheckSchema } from "@inspa/protocol";
import { describe, expect, it } from "vitest";
import { checkRows, checkWord, findingsLine, scoreMiss, scoreText } from "./check.js";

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
