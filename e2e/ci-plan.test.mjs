// ci.yml's `plan` job outputs (#1687): the same selection as each shard's and perf's own plan before, as job outputs.
import { describe, expect, it } from "vitest";
import { CI_SHARDS, ciPlan, perfPlan } from "./affected.mjs";
import { ciJobPlan, ciJobPlanOutput, shardMatrix } from "./ci-plan.mjs";

const parse = (out) => Object.fromEntries(out.split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const planOf = (files) => parse(ciJobPlanOutput(ciJobPlan(files)));

describe("shardMatrix", () => {
  it("lists the shards that run, none for 0", () => {
    expect(shardMatrix(0)).toEqual([]);
    expect(shardMatrix(1)).toEqual([1]);
    expect(shardMatrix(CI_SHARDS)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("refuses a count outside 0-6", () => {
    expect(() => shardMatrix(7)).toThrow();
    expect(() => shardMatrix(-1)).toThrow();
    expect(() => shardMatrix(1.5)).toThrow();
  });
});

describe("ciJobPlanOutput", () => {
  // Each case: the shards and perf that ran before #1687 (each job's own `--ci-plan` / `--perf-plan`) must be the ones
  // the plan job starts now, with the same projects.
  const cases = {
    "no product file (tools/ only)": ["tools/board.py"],
    "docs only": ["docs/company.md"],
    "cli/core": ["packages/cli/src/index.ts", "packages/core/src/index.ts"],
    "packages/ui": ["packages/ui/src/App.tsx"],
    "this workflow": [".github/workflows/ci.yml"],
  };
  for (const [name, files] of Object.entries(cases)) {
    it(`plans the same shards, projects and perf as before: ${name}`, () => {
      const out = planOf(files);
      const e2e = ciPlan(files);
      const perf = perfPlan(files);
      expect(JSON.parse(out.matrix)).toEqual(Array.from({ length: e2e.shards }, (_, i) => i + 1));
      expect(Number(out.shards)).toBe(e2e.shards);
      expect(out.all).toBe(String(e2e.all));
      expect(out.projects).toBe(e2e.projects.map((p) => `--project=${p}`).join(" "));
      expect(out.perf).toBe(String(perf.run));
      expect(out.summary).toBe(e2e.summary);
      expect(out.perf_summary).toBe(perf.summary);
    });
  }

  it("starts no shard and no perf for a change with no product file", () => {
    const out = planOf(["tools/board.py", ".claude/skills/engineer/SKILL.md"]);
    expect(out.matrix).toBe("[]");
    expect(out.shards).toBe("0");
    expect(out.perf).toBe("false");
  });

  it("runs every shard and perf when CI itself changed", () => {
    const out = planOf([".github/workflows/ci.yml"]);
    expect(out.matrix).toBe("[1,2,3,4,5,6]");
    expect(out.all).toBe("true");
    expect(out.projects).toBe("");
    expect(out.perf).toBe("true");
  });

  it("writes one line per key, so $GITHUB_OUTPUT reads each", () => {
    const lines = ciJobPlanOutput(ciJobPlan(["packages/ui/src/App.tsx"])).split("\n");
    expect(lines.map((l) => l.slice(0, l.indexOf("=")))).toEqual(["all", "shards", "projects", "summary", "matrix", "perf", "perf_summary"]);
  });
});
