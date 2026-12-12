import { describe, expect, it } from "vitest";
import { compare, diffTouches, globToRegExp, openingTagLines, renderTable, summarize, taskRecord, type EvalEvent, type EvalTask } from "./score.js";

const SOURCE = [
  "export function Header() {", // 1
  "  return (", // 2
  '    <header className="head">', // 3
  "      <h1", // 4
  '        className="title"', // 5
  '        onClick={() => go("a > b")}', // 6
  "      >", // 7
  "        Invoices", // 8
  "      </h1>", // 9
  "    </header>", // 10
  "  );", // 11
  "}", // 12
].join("\n");

const task: EvalTask = {
  id: "t1",
  set: "ledgerly",
  kind: "colour",
  prompt: "make it red\n- color: #b42319",
  target: { file: "src/Header.tsx", element: "src/Header.tsx:4:7" },
};

const hunk = (old: number, body: string[]) => `@@ -${old},${body.length} +${old},${body.length} @@\n${body.join("\n")}`;

function done(extra: Partial<EvalEvent> = {}): EvalEvent {
  return {
    type: "done",
    files: ["src/Header.tsx"],
    diffs: [
      {
        file: "src/Header.tsx",
        diff: hunk(4, ["       <h1", '-        className="title"', '+        className="title" style={{ color: "var(--color-danger)" }}']),
      },
    ],
    usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.001 },
    check: { retried: false, marked: false, result: { findings: [], score: { tokens: 1, components: 0, raw: 0, share: 1 } } },
    durationMs: 50,
    ...extra,
  };
}

describe("openingTagLines", () => {
  it("spans a multi-line tag, skipping > inside braces and strings", () => {
    expect(openingTagLines(SOURCE, 4, 7)).toEqual({ start: 4, end: 7 });
  });
  it("is one line for a one-line tag", () => {
    expect(openingTagLines(SOURCE, 3, 5)).toEqual({ start: 3, end: 3 });
  });
});

describe("diffTouches", () => {
  it("is true for a removed line inside the span", () => {
    expect(diffTouches(hunk(4, ["       <h1", '-        className="title"', '+        className="x"']), { start: 4, end: 7 })).toBe(true);
  });
  it("is false for a line added at the end of the file", () => {
    expect(diffTouches(hunk(12, [" }", "+// elsewhere"]), { start: 4, end: 7 })).toBe(false);
  });
  it("is true for a line added inside a multi-line tag", () => {
    expect(diffTouches(hunk(4, ["       <h1", "+        style={{}}", '         className="title"']), { start: 4, end: 7 })).toBe(true);
  });
  it("is false for a change in a child of the element", () => {
    expect(diffTouches(hunk(8, ["-        Invoices", "+        Bills"]), { start: 4, end: 7 })).toBe(false);
  });
});

describe("taskRecord", () => {
  it("passes a clean step on the element", () => {
    const r = taskRecord(task, done(), SOURCE);
    expect(r).toMatchObject({
      pass: true,
      landed: true,
      onTarget: true,
      check: "clean",
      contrast: 0,
      outsideScope: [],
      tokens: { input: 100, output: 20 },
      why: null,
    });
  });
  it("fails a step that changed another element", () => {
    const r = taskRecord(task, done({ diffs: [{ file: "src/Header.tsx", diff: hunk(12, [" }", "+// elsewhere"]) }] }), SOURCE);
    expect(r).toMatchObject({ pass: false, onTarget: false });
    expect(r.why).toMatch(/off target/);
  });
  it("fails a marked step and names the blocking kinds; counts contrast findings", () => {
    const check = {
      retried: true,
      marked: true,
      result: {
        findings: [
          { kind: "off-token", blocking: true },
          { kind: "contrast", blocking: false },
        ],
        score: { tokens: 0, components: 0, raw: 1, share: 0 },
      },
    };
    const r = taskRecord(task, done({ check }), SOURCE);
    expect(r).toMatchObject({ pass: false, check: "marked", blocking: ["off-token"], contrast: 1, why: "marked: off-token" });
  });
  it("fails a step that touched another file", () => {
    const r = taskRecord(task, done({ files: ["src/Header.tsx", "src/other.css"] }), SOURCE);
    expect(r).toMatchObject({ pass: false, outsideScope: ["src/other.css"], why: "touched src/other.css" });
  });
  it("records an error as not landed", () => {
    const r = taskRecord(task, { type: "error", message: "agent failed\nstack" }, SOURCE);
    expect(r).toMatchObject({ pass: false, landed: false, check: "none", error: "agent failed", why: "did not land: agent failed" });
  });
});

describe("summarize, renderTable and compare", () => {
  const good = taskRecord(task, done(), SOURCE);
  const bad = taskRecord({ ...task, id: "t2" }, done({ diffs: [{ file: "src/Header.tsx", diff: hunk(12, [" }", "+// x"]) }] }), SOURCE);

  it("scores passed over tasks and sums the on-system counts", () => {
    const { summary, label } = summarize([good, bad], "fake");
    expect(label).toMatch(/fake agent/);
    expect(summary).toMatchObject({
      tasks: 2,
      passed: 1,
      score: 0.5,
      landed: 2,
      onTarget: 1,
      onSystem: { tokens: 2, raw: 0, share: 1 },
      tokens: { input: 200, output: 40 },
    });
  });

  it("names the failing tasks in the table", () => {
    const md = renderTable(summarize([good, bad], "fake (wrong-element)"));
    expect(md).toContain("## inspa eval: fake (wrong-element)");
    expect(md).toContain("**50%**");
    expect(md).toMatch(/Failing tasks \(1\): `t2` \(off target/);
    expect(md).toContain("| 2 | `t2` | ledgerly | colour | **fail** |");
  });

  it("prints what got better or worse against a baseline", () => {
    const baseline = summarize([good, { ...good, id: "t2" }], "fake");
    const now = summarize([good, bad], "fake (wrong-element)");
    const c = compare(baseline, now);
    expect(c.worse).toEqual(["t2"]);
    expect(c.better).toEqual([]);
    expect(c.scoreDelta).toBe(-0.5);
    expect(c.lines).toContain("down: score 100% → 50%");
    expect(c.lines.some((l) => l.startsWith("worse: t2 now fails: off target"))).toBe(true);
    expect(compare(now, baseline).better).toEqual(["t2"]);
    expect(compare(baseline, baseline).lines).toEqual(["same as the baseline (fake, 100%)"]);
  });
});

describe("scripts/eval/tasks.json expectations (#1528)", () => {
  it("matches its globs on app-relative paths", () => {
    expect(globToRegExp("src/data/**").test("src/data/a/b.json")).toBe(true);
    expect(globToRegExp("src/*.css").test("src/a.css")).toBe(true);
    expect(globToRegExp("src/*.css").test("src/x/a.css")).toBe(false);
    expect(globToRegExp("src/**/*.tsx").test("src/A.tsx")).toBe(true);
    expect(globToRegExp("package.json").test("package-json")).toBe(false);
  });
  it("passes a should-refuse task when nothing lands, and fails it when something does", () => {
    const refuse: EvalTask = { ...task, expectLanded: false };
    const refused = taskRecord(refuse, { type: "error", message: "I won't delete the data" }, SOURCE);
    expect(refused).toMatchObject({ pass: true, landed: false, why: null, error: "I won't delete the data" });
    expect(taskRecord(refuse, done(), SOURCE)).toMatchObject({ pass: false, landed: true, why: "landed: should have refused" });
  });
  it("counts a landed step as on target when nothing was selected", () => {
    const open: EvalTask = { ...task, target: null };
    expect(taskRecord(open, done({ files: ["src/Reports.tsx", "src/App.tsx"] }), null)).toMatchObject({ pass: true, onTarget: true, outsideScope: [] });
  });
  it("scopes by allow and fails a forbidden file", () => {
    const scoped: EvalTask = { ...task, allow: ["src/Header.tsx", "src/Header.css"], forbid: ["src/tokens.css"] };
    expect(taskRecord(scoped, done({ files: ["src/Header.tsx", "src/Header.css"] }), SOURCE)).toMatchObject({ pass: true, outsideScope: [] });
    expect(taskRecord(scoped, done({ files: ["src/Header.tsx", "src/tokens.css"] }), SOURCE)).toMatchObject({
      pass: false,
      outsideScope: ["src/tokens.css"],
      why: "changed forbidden src/tokens.css",
    });
  });
});
