// Duration-balanced e2e shards (#1522): every planned spec runs on exactly one shard, and the bins are even.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CI_SHARDS, CI_SKIP } from "./affected.mjs";
import { specProjects } from "./projects.mjs";
import { balance, fileFilter, loadDurations, plannedSpecs, shardSpecs, STALE_AT, stalenessNote, unrecorded } from "./shards.mjs";

const SHARDS = join(dirname(fileURLToPath(import.meta.url)), "shards.mjs");
const ALL = specProjects();
const RUNNABLE = ALL.filter((p) => !CI_SKIP.includes(p.name)).map((p) => p.spec);

/** Every shard's specs, concatenated: the union must be the planned specs, each once. */
const allShards = (shards, projects, durations) => Array.from({ length: shards }, (_, i) => shardSpecs(i + 1, shards, projects, { durations })).flat();

describe("balance", () => {
  it("puts every spec in exactly one bin, longest first into the lightest bin", () => {
    const d = { "a.spec.ts": 10, "b.spec.ts": 7, "c.spec.ts": 5, "d.spec.ts": 3, "e.spec.ts": 2 };
    const bins = balance(Object.keys(d), d, 2);
    expect(bins.map((b) => b.specs)).toEqual([
      ["a.spec.ts", "d.spec.ts"],
      ["b.spec.ts", "c.spec.ts", "e.spec.ts"],
    ]);
    expect(bins.map((b) => b.seconds)).toEqual([13, 14]);
  });

  it("weighs an unknown spec as the mean, and splits by count when nothing is recorded", () => {
    const bins = balance(["new.spec.ts", "a.spec.ts", "b.spec.ts"], { "a.spec.ts": 10, "b.spec.ts": 2 }, 2);
    expect(bins.map((b) => b.specs)).toEqual([["a.spec.ts"], ["b.spec.ts", "new.spec.ts"]]);
    expect(balance(["c", "a", "b", "d"], {}, 2).map((b) => b.specs)).toEqual([
      ["a", "c"],
      ["b", "d"],
    ]);
  });

  it("drops duplicates, leaves extra bins empty and refuses a bad shard count", () => {
    expect(balance(["a", "a"], {}, 3).map((b) => b.specs)).toEqual([["a"], [], []]);
    expect(() => balance(["a"], {}, 0)).toThrow(/positive integer/);
  });
});

describe("shardSpecs", () => {
  it("covers every runnable spec exactly once on 1 to 4 shards, with the committed durations", () => {
    const durations = loadDurations();
    for (let n = 1; n <= CI_SHARDS; n++) {
      const got = allShards(n, [], durations);
      expect(got.length).toBe(RUNNABLE.length);
      expect([...got].sort()).toEqual([...RUNNABLE].sort());
    }
  });

  it("covers a selective plan's specs exactly once, and only those", () => {
    const projects = RUNNABLE.slice(0, 25).map((s) => s.slice("e2e/".length, -".spec.ts".length));
    const got = allShards(2, projects, loadDurations());
    expect([...got].sort()).toEqual(RUNNABLE.slice(0, 25).sort());
  });

  it("keeps CI_SKIP specs out of the whole suite and rejects an unknown project or shard", () => {
    expect(plannedSpecs([])).not.toContain("e2e/perf.spec.ts");
    expect(() => plannedSpecs(["no-such-spec"])).toThrow(/no spec for project/);
    expect(() => shardSpecs(5, 4)).toThrow(/not in 1..4/);
  });

  it("balances the committed durations: slowest bin within 1.2x the mean on 4 shards", () => {
    const durations = loadDurations();
    const seconds = balance(RUNNABLE, durations, CI_SHARDS).map((b) => b.seconds);
    const mean = seconds.reduce((a, b) => a + b, 0) / seconds.length;
    expect(Math.max(...seconds) / mean).toBeLessThan(1.2);
  });

  it("main-e2e.yml's shards: the matrix and SHARDS agree, every spec runs once, slowest bin within 1.2x the mean", () => {
    const yml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", ".github", "workflows", "main-e2e.yml"), "utf8");
    const matrix = /^\s+shard: \[([\d, ]+)\]$/m.exec(yml)?.[1].split(",").map(Number);
    const n = Number(/^\s+SHARDS: "(\d+)"$/m.exec(yml)?.[1]);
    expect(n).toBe(6);
    expect(matrix).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    expect(yml).toContain('node e2e/shards.mjs "$SHARD" "$SHARDS"');
    expect(yml).toContain('--shard="$SHARD/$SHARDS"');
    const durations = loadDurations();
    const got = allShards(n, [], durations);
    expect(got.length).toBe(RUNNABLE.length);
    expect([...got].sort()).toEqual([...RUNNABLE].sort());
    const seconds = balance(RUNNABLE, durations, n).map((b) => b.seconds);
    const mean = seconds.reduce((a, b) => a + b, 0) / seconds.length;
    expect(Math.max(...seconds) / mean).toBeLessThan(1.2);
  });

  it("records a duration for most runnable specs (a sanity floor: new specs warn in CI, they don't fail here)", () => {
    const durations = loadDurations();
    expect(RUNNABLE.filter((s) => s in durations).length / RUNNABLE.length).toBeGreaterThan(0.5);
  });
});

describe("staleness", () => {
  it("lists the planned specs with no recorded duration, once and sorted", () => {
    const d = { "e2e/a.spec.ts": 3, "e2e/z.spec.ts": 0 };
    expect(unrecorded(["e2e/c.spec.ts", "e2e/a.spec.ts", "e2e/b.spec.ts", "e2e/c.spec.ts", "e2e/z.spec.ts"], d)).toEqual(["e2e/b.spec.ts", "e2e/c.spec.ts"]);
    expect(unrecorded(["e2e/a.spec.ts"], d)).toEqual([]);
    expect(unrecorded(["constructor", "toString"], {})).toEqual(["constructor", "toString"]);
  });

  it("is silent with none, a plain note below STALE_AT and a CI warning from it", () => {
    expect(stalenessNote([])).toBe("");
    const few = Array.from({ length: STALE_AT - 1 }, (_, i) => `e2e/s${i}.spec.ts`);
    expect(stalenessNote(few)).not.toMatch(/^::warning::/);
    expect(stalenessNote(few)).toContain("e2e/s0.spec.ts");
    const many = [...few, "e2e/new.spec.ts"];
    expect(stalenessNote(many)).toMatch(/^::warning::5 planned spec\(s\) have no duration/);
    expect(stalenessNote(many)).toContain("--spec-durations");
  });

  it("keeps the note off stdout, so ci.yml's spec list stays file filters only", () => {
    const out = execFileSync(process.execPath, [SHARDS, "1", "4"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const lines = out.trim().split("\n");
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.startsWith("/(?:^|\\/)e2e\\/")).toBe(true);
      expect(line.endsWith("$/")).toBe(true);
    }
  });
});

describe("loadDurations and fileFilter", () => {
  it("reads numbers only, and {} for a missing or broken file", () => {
    const dir = mkdtempSync(join(tmpdir(), "shards-"));
    try {
      const f = join(dir, "d.json");
      writeFileSync(f, JSON.stringify({ "e2e/a.spec.ts": 3.5, "e2e/b.spec.ts": "x", "e2e/c.spec.ts": -1 }));
      expect(loadDurations(f)).toEqual({ "e2e/a.spec.ts": 3.5 });
      writeFileSync(f, "[1]");
      expect(loadDurations(f)).toEqual({});
      writeFileSync(f, "{not json");
      expect(loadDurations(f)).toEqual({});
      expect(loadDurations(join(dir, "missing.json"))).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("matches the one file: escaped and anchored at the end", () => {
    const re = (spec) => {
      const m = /^\/(.*)\/$/.exec(fileFilter(spec));
      return new RegExp(m[1]);
    };
    expect(re("e2e/dev.spec.ts").test("/repo/e2e/dev.spec.ts")).toBe(true);
    expect(re("e2e/dev.spec.ts").test("/repo/e2e/dev.spec.tsx")).toBe(false);
    expect(re("e2e/dev.spec.ts").test("/repo/e2e/devXspec.ts")).toBe(false);
    expect(re("e2e/editor.spec.ts").test("/repo/e2e/v3-editor.spec.ts")).toBe(false);
    expect(re("e2e/editor.spec.ts").test("/repo/x-e2e/editor.spec.ts")).toBe(false);
  });
});
