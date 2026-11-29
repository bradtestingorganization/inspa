// Gate 11 (#513): the runner's scoring, threshold and prompt-set logic, and a guard that every prompt still points at an
// element of examples/ledgerly (another lane editing Ledgerly must not quietly turn the nightly into noise).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { armResult, checkPassFor, LABEL, promptText, renderReport, selectPrompts, sumScores, summarize, validatePrompts } from "./lib.mjs";
import { checkAgentEnv, parseArgs, ROOT, UsageError } from "./run.mjs";

const done = ({ marked = false, retried = false, score = { tokens: 1, components: 0, raw: 0, share: 1 }, blocking = [] } = {}) => ({
  type: "done",
  check: { marked, retried, result: { score, findings: blocking.map((kind) => ({ kind, blocking: true, message: kind })) } },
});
const clean = () => armResult(done());
const marked = () => armResult(done({ marked: true, score: { tokens: 0, components: 0, raw: 1, share: 0 }, blocking: ["off-token"] }));
const rowsOf = (onArms) => onArms.map((on, i) => ({ id: `p${i}`, kind: "colour", agent: "fake", why: "w", off: marked(), on }));

describe("armResult", () => {
  it("reads a landed step's check and score", () => {
    expect(armResult(done({ retried: true }))).toEqual({
      ok: true,
      error: null,
      landed: true,
      marked: false,
      retried: true,
      score: { tokens: 1, components: 0, raw: 0, share: 1 },
      blocking: [],
    });
    expect(marked()).toMatchObject({ ok: true, marked: true, blocking: ["off-token"] });
  });
  it("counts an error event, or a step with no check, as a run that did not finish and is not on-system", () => {
    expect(armResult({ type: "error", error: "boom\nstack" })).toMatchObject({ ok: false, error: "boom", marked: true, score: null });
    expect(armResult({ type: "done" })).toMatchObject({ ok: false, error: "the step has no check result", marked: true });
    expect(armResult(undefined)).toMatchObject({ ok: false, marked: true });
  });
});

describe("summarize", () => {
  it("rates each arm by the runs whose landed step has no blocking finding", () => {
    const s = summarize(rowsOf([clean(), clean(), clean(), marked()]), { threshold: 0.5 });
    expect(s.arms.on).toMatchObject({ runs: 4, clean: 3, marked: 1, failed: 0, onSystemRate: 0.75 });
    expect(s.arms.off).toMatchObject({ runs: 4, clean: 0, marked: 4, onSystemRate: 0 });
    expect(s.label).toBe(LABEL);
    expect(s.looks.ran).toEqual(["off-token", "contrast"]);
  });
  it("passes exactly at the threshold and fails just below it", () => {
    const nine = Array.from({ length: 9 }, clean);
    expect(summarize(rowsOf([...nine, marked()]), { threshold: 0.9 }).pass).toBe(true);
    expect(summarize(rowsOf([...nine.slice(1), marked(), marked()]), { threshold: 0.9 }).pass).toBe(false);
  });
  it("fails with no runs, and counts a run that did not finish against the rate", () => {
    expect(summarize([], { threshold: 0.9 }).pass).toBe(false);
    const s = summarize(rowsOf([clean(), armResult({ type: "error", error: "timeout" })]), { threshold: 0.5 });
    expect(s.arms.on).toMatchObject({ failed: 1, clean: 1, onSystemRate: 0.5 });
    expect(s.pass).toBe(true);
  });
});

describe("sumScores", () => {
  it("adds the counts and never averages the shares", () => {
    // Averaging the shares would give 0.5; the counts give 1 of 4.
    expect(sumScores([{ tokens: 1, components: 0, raw: 0, share: 1 }, { tokens: 0, components: 0, raw: 3, share: 0 }, null])).toEqual({
      tokens: 1,
      components: 0,
      raw: 3,
      share: 0.25,
    });
    expect(sumScores([])).toEqual({ tokens: 0, components: 0, raw: 0 });
  });
});

describe("renderReport", () => {
  it("labels the numbers, lists the looks, both rates and the verdict, and one row per prompt", () => {
    const md = renderReport(summarize(rowsOf([clean(), marked()]), { threshold: 0.9 }));
    expect(md).toContain(LABEL);
    expect(md).toContain("Looks that ran: off-token, contrast.");
    expect(md).toContain("critics (#455)");
    expect(md).toContain("checkPass: { retry: false }");
    expect(md).toMatch(/\| Check pass off \| \*\*0%\*\* \(0\/2\)/);
    expect(md).toMatch(/\| Check pass on \| \*\*50%\*\* \(1\/2\)/);
    expect(md).toContain("Verdict: **fail**");
    expect(md).toContain("| 1 | `p0` | colour | fake | 0% (marked) | 100% | no | no |");
    expect(md).toContain("| 2 | `p1` | colour | fake | 0% (marked) | 0% (marked) | no | yes |");
  });
});

describe("prompts", () => {
  const p = {
    id: "a",
    kind: "colour",
    why: "w",
    agent: "fake",
    prompt: "make it red\n- color: var(--color-danger)",
    target: { file: "src/App.tsx", element: "src/App.tsx:6:7" },
  };
  const cfg = (prompts) => ({ schemaVersion: 1, app: "examples/ledgerly", threshold: 0.9, prompts });

  it("rejects a duplicate id, a target that is not file:line:column, and a file that is not the element's", () => {
    expect(() => validatePrompts(cfg([p, p]))).toThrow("id is used twice");
    expect(() => validatePrompts(cfg([{ ...p, target: { file: "src/App.tsx", element: "src/App.tsx:6" } }]))).toThrow(
      "target.element must be file:line:column",
    );
    expect(() => validatePrompts(cfg([{ ...p, target: { file: "src/Other.tsx", element: "src/App.tsx:6:7" } }]))).toThrow(
      "target.file must be the element's file",
    );
    expect(() => validatePrompts(cfg([{ ...p, agent: "claude" }]))).toThrow("agent must be fake or fake:stubborn");
    expect(() => validatePrompts({ ...cfg([p]), threshold: 2 })).toThrow("threshold");
    expect(validatePrompts(cfg([p]))).toBeTruthy();
  });
  it("selects one prompt with --only, and names an unknown one", () => {
    expect(selectPrompts(cfg([p]), "a")).toEqual([p]);
    expect(selectPrompts(cfg([p]), null)).toEqual([p]);
    expect(() => selectPrompts(cfg([p]), "nope")).toThrow('no prompt "nope"');
  });
  it("puts the stubborn hint on the sentence and keeps the style lines", () => {
    expect(promptText(p)).toBe(p.prompt);
    expect(promptText({ ...p, agent: "fake:stubborn" })).toBe("make it red fake:stubborn\n- color: var(--color-danger)");
  });
  it("runs the check pass off as look-and-score without a retry, and on as the full pass", () => {
    expect(checkPassFor("off")).toEqual({ retry: false });
    expect(checkPassFor("on")).toBe(true);
    expect(() => checkPassFor("x")).toThrow();
  });
});

describe("run.mjs", () => {
  it("refuses any agent but the fake one", () => {
    expect(() => checkAgentEnv({ INSPA_AGENT: "claude" })).toThrow(UsageError);
    expect(() => checkAgentEnv({ INSPA_AGENT: "fake" })).not.toThrow();
    expect(() => checkAgentEnv({ INSPA_AGENT: "fake:stubborn" })).not.toThrow();
    expect(() => checkAgentEnv({})).not.toThrow();
  });
  it("parses --only and --out, and refuses what it does not know", () => {
    expect(parseArgs(["--only", "x"]).only).toBe("x");
    expect(() => parseArgs(["--only"])).toThrow(UsageError);
    expect(() => parseArgs(["--bogus"])).toThrow(UsageError);
  });
});

describe("prompts.json", () => {
  const cfg = validatePrompts(JSON.parse(readFileSync(join(ROOT, "scripts", "gate11", "prompts.json"), "utf8")));

  it("has 50 prompts, a few stubborn ones, and a threshold the stubborn ones leave room for", () => {
    expect(cfg.prompts).toHaveLength(50);
    expect(new Set(cfg.prompts.map((p) => p.id)).size).toBe(50);
    const stubborn = cfg.prompts.filter((p) => p.agent === "fake:stubborn").length;
    expect(stubborn).toBeGreaterThan(0);
    expect((cfg.prompts.length - stubborn) / cfg.prompts.length).toBeGreaterThanOrEqual(cfg.threshold);
  });
  it("points every prompt at the opening tag of an element in the app", () => {
    for (const p of cfg.prompts) {
      const [file, line, column] = p.target.element.split(":");
      const text = readFileSync(join(ROOT, cfg.app, file), "utf8").split("\n")[Number(line) - 1] ?? "";
      expect(text.slice(Number(column) - 1), `${p.id}: ${p.target.element}`).toMatch(/^<[a-z][a-z0-9]*[\s>]/);
    }
  });
});
