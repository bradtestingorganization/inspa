import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { compareRuns, DEFAULT_BANDS, parseCompareArgs, renderCompare, runCompare, runsDirOf } from "./compare.js";
import { runEval } from "./run.js";

/** Two recorded fake-agent runs (`runA`, `runB`): one landed regression, one improvement, noise, one-sided tasks, bad files. */
const FIXTURES = fileURLToPath(new URL("./fixtures/compare/", import.meta.url));
const GOLDEN = join(FIXTURES, "expected.md");

const io = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) } };
};

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

describe("inspa eval compare on the recorded fixtures", () => {
  it("matches the golden table, verdicts and summary, and exits 1 on the planted landed regression", async () => {
    const { out, err, io: sink } = io();
    const t0 = Date.now();
    const code = await runEval(["compare", "runA", "runB"], sink, FIXTURES);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(err).toEqual([]);
    const text = out.join("");
    if (process.env["UPDATE_GOLDEN"]) writeFileSync(GOLDEN, text);
    expect(text).toBe(readFileSync(GOLDEN, "utf8"));
    expect(code).toBe(1);
  });

  it("gives each task the verdict its scores call for", () => {
    const r = compareRuns(join(FIXTURES, "runA"), join(FIXTURES, "runB"), DEFAULT_BANDS, FIXTURES);
    const v = Object.fromEntries(r.rows.map((x) => [x.task, x.status === "compared" ? x.verdict : x.status]));
    expect(v).toEqual({
      "t01-same": "same",
      "t02-better": "better",
      "t03-landed-regression": "worse",
      "t04-on-system-worse": "worse",
      "t05-only-a": "only-a",
      "t06-only-b": "only-b",
      "t07-malformed": "unreadable",
      "t08-missing": "unreadable",
      "t09-typecheck-regression": "worse",
    });
    expect(r.counts).toEqual({ better: 1, same: 1, worse: 3, onlyA: 1, onlyB: 1, unreadable: 2 });
    expect(r.summary).toBe(
      "1 better · 1 same · 3 worse (t03-landed-regression landed → not landed; t09-typecheck-regression typecheck pass → fail) · 1 only in A · 1 only in B · 2 unreadable",
    );
    // A worse on-system score and a slower time are worse, but only landed and typecheck gate.
    expect(r.rows.find((x) => x.task === "t04-on-system-worse")!.gating).toEqual([]);
    expect(r.regressed).toBe(true);
  });

  it("names the unreadable file and why, and still compares the rest", () => {
    const r = compareRuns(join(FIXTURES, "runA"), join(FIXTURES, "runB"), DEFAULT_BANDS, FIXTURES);
    expect(r.rows.find((x) => x.task === "t07-malformed")!.unreadable).toEqual([
      { side: "B", path: join("runB", "t07-malformed", "result.json"), why: "not valid JSON" },
    ]);
    expect(r.rows.find((x) => x.task === "t08-missing")!.unreadable).toEqual([
      { side: "B", path: join("runB", "t08-missing", "result.json"), why: "no result.json" },
    ]);
    expect(r.rows.filter((x) => x.status === "compared")).toHaveLength(5);
  });

  it("--json prints the same table as data", async () => {
    const { out, io: sink } = io();
    const code = await runEval(["compare", "runA", "runB", "--json"], sink, FIXTURES);
    expect(code).toBe(1);
    const j = JSON.parse(out.join(""));
    expect(j.summary).toMatch(/^1 better · 1 same · 3 worse/);
    expect(j.rows).toHaveLength(9);
    const t03 = j.rows.find((x: { task: string }) => x.task === "t03-landed-regression");
    expect(t03.scores[0]).toEqual({ score: "landed", a: "landed", b: "not landed", delta: "", verdict: "worse" });
  });
});

describe("noise bands", () => {
  const copy = () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-eval-compare-"));
    temps.push(dir);
    cpSync(FIXTURES, dir, { recursive: true });
    return dir;
  };

  it("a wider band turns a worse on-system and time into same", () => {
    const r = compareRuns(join(FIXTURES, "runA"), join(FIXTURES, "runB"), { ...DEFAULT_BANDS, onSystem: 0.3, time: 0.5 }, FIXTURES);
    expect(
      r.rows
        .find((x) => x.task === "t04-on-system-worse")!
        .scores.filter((s) => s.verdict === "worse")
        .map((s) => s.score),
    ).toEqual(["checkPass"]);
  });

  it("small changes stay inside the default bands", () => {
    const r = compareRuns(join(FIXTURES, "runA"), join(FIXTURES, "runB"), DEFAULT_BANDS, FIXTURES);
    const t01 = r.rows.find((x) => x.task === "t01-same")!;
    expect(t01.scores.map((s) => [s.score, s.delta, s.verdict])).toEqual([
      ["landed", "", "same"],
      ["typecheck", "", "same"],
      ["checkPass", "", "same"],
      ["onSystem", "+0.02", "same"],
      ["critics", "+0.02", "same"],
      ["costUsd", "+5%", "same"],
      ["ms", "+9%", "same"],
    ]);
  });

  it("parses band flags, absolute and relative", () => {
    const o = parseCompareArgs(["a", "b", "--band-onsystem", "0.1", "--band-critics=10%", "--band-cost", "20%", "--band-time", "25"], "/w");
    expect(o.bands).toEqual({ onSystem: 0.1, critics: 0.1, cost: 0.2, time: 0.25 });
    expect(o.a).toBe("/w/a");
    expect(() => parseCompareArgs(["a"], "/w")).toThrow(/two runs/);
    expect(() => parseCompareArgs(["a", "b", "--band-time", "x"], "/w")).toThrow(/number/);
  });

  it("no regression: exit 0; a usage error: exit 2", async () => {
    const dir = copy();
    unlinkSync(join(dir, "runB", "t03-landed-regression", "result.json"));
    writeFileSync(
      join(dir, "runB", "t09-typecheck-regression", "result.json"),
      JSON.stringify({ schemaVersion: 1, landed: true, files: [], checkPass: "clean", onSystem: 1, typecheck: true, tokens: null, ms: 5000, error: null }),
    );
    const { out, io: sink } = io();
    expect(await runCompare(["runA", "runB"], sink, dir)).toBe(0);
    expect(out.join("")).toContain("Unreadable: `t03-landed-regression`: B runB/t03-landed-regression/result.json (no result.json).");
    const bad = io();
    expect(await runCompare(["runA"], bad.io, dir)).toBe(2);
    expect(bad.err.join("")).toContain("needs two runs");
    expect(await runCompare(["runA", "nope"], bad.io, dir)).toBe(2);
  });

  it("a result.json that fails the contract is unreadable with the reason", () => {
    const dir = copy();
    writeFileSync(join(dir, "runA", "t01-same", "result.json"), JSON.stringify({ schemaVersion: 1, landed: "yes", ms: 1 }));
    const r = compareRuns(join(dir, "runA"), join(dir, "runB"), DEFAULT_BANDS, dir);
    expect(r.rows.find((x) => x.task === "t01-same")!.unreadable).toEqual([
      { side: "A", path: join("runA", "t01-same", "result.json"), why: "landed must be a boolean" },
    ]);
    expect(renderCompare(r)).toContain("Unreadable: `t01-same`: A runA/t01-same/result.json (landed must be a boolean).");
  });

  it("accepts an eval --out directory that holds runs/", () => {
    const dir = copy();
    cpSync(join(dir, "runA"), join(dir, "outA", "runs"), { recursive: true });
    expect(runsDirOf(join(dir, "outA"))).toBe(join(dir, "outA", "runs"));
    expect(runsDirOf(join(dir, "runA"))).toBe(join(dir, "runA"));
  });
});
