// Combine options (#472): pure helpers (hunks, conflicts, label, instruction) and combineVariants
// with the fake agent and a mock dev server.
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./agent/fake.js";
import type { EditTask } from "@inspa/agents";
import type { DevServerStarter } from "./devserver.js";
import type { FileDiff } from "./edit/diff.js";
import { cleanupVariants, combineVariants, createVariants, regenerateVariant } from "./variants.js";
import { CombineError, type CombineSource, combineConflicts, combinedLabel, combineInstruction, optionHunks } from "./variants-combine.js";

const diff = (file: string, text: string): FileDiff => ({ file, status: "modified", diff: text, added: 1, removed: 1 });

const B: CombineSource = {
  id: "x-b",
  letter: "b",
  headline: "Bolder header",
  diffs: [
    diff("src/Header.tsx", '@@ -3,2 +3,2 @@\n <header>\n-  <h1>Hi</h1>\n+  <h1 className="bold">Hi</h1>\n@@ -20 +20 @@\n-  padding: 4px;\n+  padding: 8px;\n'),
  ],
};
const C: CombineSource = {
  id: "x-c",
  letter: "c",
  diffs: [
    diff("src/Header.tsx", '@@ -4 +4 @@\n-  <h1>Hi</h1>\n+  <h1 className="blue">Hi</h1>\n'),
    diff("src/Table.tsx", '@@ -10,3 +10,3 @@\n <table>\n-  <tr className="row">\n+  <tr className="row striped">\n'),
  ],
  changedFiles: ["src/Header.tsx", "src/Table.tsx", "public/logo.png"],
};

describe("optionHunks", () => {
  it("splits diffs into keyed hunks with old-side ranges and a one-line label", () => {
    const h = optionHunks(B);
    expect(h.map((x) => x.key)).toEqual(["src/Header.tsx#0", "src/Header.tsx#1"]);
    expect(h[0]).toMatchObject({ oldStart: 3, oldEnd: 4, label: '<h1 className="bold">Hi</h1>' });
    expect(h[1]).toMatchObject({ oldStart: 20, oldEnd: 20, label: "padding: 8px;" });
    // A changed file without a diff is one whole-file hunk.
    expect(optionHunks(C).map((x) => x.key)).toEqual(["src/Header.tsx#0", "src/Table.tsx#0", "public/logo.png#all"]);
  });
});

describe("combinedLabel", () => {
  it("names the source options in letter order", () => {
    expect(combinedLabel(["c", "b"])).toBe("Combined from B + C");
    expect(combinedLabel(["a", "b", "d"])).toBe("Combined from A + B + D");
  });
});

describe("combineConflicts", () => {
  it("flags ticked hunks from different options on overlapping lines of the same file", () => {
    const c = combineConflicts(
      [B, C],
      [
        { id: "x-b", hunks: ["src/Header.tsx#0"] },
        { id: "x-c", hunks: ["src/Header.tsx#0"] },
      ],
    );
    expect(c).toHaveLength(1);
    expect(c[0]!.message).toBe("B and C both change src/Header.tsx line 4");
  });
  it("is empty for different files or non-overlapping lines", () => {
    expect(
      combineConflicts(
        [B, C],
        [
          { id: "x-b", hunks: ["src/Header.tsx#1"] },
          { id: "x-c", hunks: ["src/Header.tsx#0", "src/Table.tsx#0"] },
        ],
      ),
    ).toEqual([]);
  });
});

describe("combineInstruction", () => {
  it("contains only the ticked hunks, labelled by option, and the note", () => {
    const r = combineInstruction({
      prompt: "Bolder header, give me 3 options",
      options: [B, C],
      picks: [
        { id: "x-b", hunks: ["src/Header.tsx#0"] },
        { id: "x-c", hunks: ["src/Table.tsx#0"] },
      ],
      note: "keep it calm",
    });
    expect(r.label).toBe("Combined from B + C");
    expect(r.letters).toEqual(["b", "c"]);
    expect(r.prompt).toContain('The designer asked: "Bolder header, give me 3 options"');
    expect(r.prompt).toContain("### From option B (Bolder header)");
    expect(r.prompt).toContain('className="bold"');
    expect(r.prompt).toContain("### From option C");
    expect(r.prompt).toContain('className="row striped"');
    expect(r.prompt).toContain("Designer's note: keep it calm");
    expect(r.prompt).not.toContain("Overlapping");
    // Unticked hunks are left out.
    expect(r.prompt).not.toContain("padding: 8px");
    expect(r.prompt).not.toContain('className="blue"');
    expect(r.changes).toEqual(['B: src/Header.tsx: <h1 className="bold">Hi</h1>', 'C: src/Table.tsx: <tr className="row striped">']);
  });
  it("passes overlapping picks on with a merge instruction", () => {
    const r = combineInstruction({
      prompt: "p",
      options: [B, C],
      picks: [
        { id: "x-b", hunks: ["src/Header.tsx#0"] },
        { id: "x-c", hunks: ["src/Header.tsx#0"] },
      ],
    });
    expect(r.conflicts).toHaveLength(1);
    expect(r.prompt).toContain("### Overlapping changes\n- B and C both change src/Header.tsx line 4.");
  });
  it("refuses a single option and unknown changes", () => {
    const run = (picks: { id: string; hunks: string[] }[]) => () => combineInstruction({ prompt: "p", options: [B, C], picks });
    expect(
      run([
        { id: "x-b", hunks: ["src/Header.tsx#0"] },
        { id: "x-c", hunks: [] },
      ]),
    ).toThrow(CombineError);
    expect(
      run([
        { id: "x-b", hunks: ["nope#0"] },
        { id: "x-c", hunks: ["src/Table.tsx#0"] },
      ]),
    ).toThrow(/no change "nope#0"/);
    expect(
      run([
        { id: "x-z", hunks: ["a#0"] },
        { id: "x-c", hunks: ["src/Table.tsx#0"] },
      ]),
    ).toThrow(/No live option/);
  });
});

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const task: EditTask = { prompt: "Make the summary stand out", context: { target: { file: "src/App.tsx", line: 7, component: "App" } } };

describe("combineVariants", () => {
  let dir: string;
  let repo: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-combine-"));
    repo = path.join(dir, "repo");
    await cp(FIXTURE, repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "commit.gpgsign", "false");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "init");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("adds a 4th option labelled 'Combined from A + C', built from only the ticked hunks", async () => {
    const stopped: number[] = [];
    const start: DevServerStarter = async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => void stopped.push(port) });
    const set = await createVariants({ root: repo, n: 3, slug: "stand out", task, agent: new FakeAgent(), startDevServer: start });
    const [a, , c] = set;
    const ha = optionHunks(a!);
    const hc = optionHunks(c!);
    expect(ha.length).toBeGreaterThan(0);
    expect(hc.length).toBeGreaterThan(0);
    const prompts: string[] = [];
    const agent = new FakeAgent();
    const spy: typeof agent = Object.assign(Object.create(Object.getPrototypeOf(agent)), agent, {
      run: (t: EditTask, o: Parameters<FakeAgent["run"]>[1]) => {
        prompts.push(t.prompt);
        return agent.run(t, o);
      },
    });
    // The fake agent's options all edit the same lines: the picks overlap, which is flagged and passed on.
    const picks = [
      { id: a!.id, hunks: [ha[0]!.key] },
      { id: c!.id, hunks: [hc[0]!.key] },
    ];
    expect(combineConflicts(set, picks).map((x) => x.message)).toEqual([expect.stringMatching(/^A and C both change src\/App.tsx lines/)]);
    const r = await combineVariants({ root: repo, variants: set, picks, note: "calm", task, agent: spy, startDevServer: start });
    expect(r.variants).toHaveLength(4);
    expect(r.variants.slice(0, 3)).toEqual(set);
    const d = r.variants[3]!;
    expect(r.combined).toBe(d.id);
    expect(d.letter).toBe("d");
    expect(d.id).toBe("stand-out-combined-d");
    expect(d.combinedFrom).toEqual(["a", "c"]);
    expect(d.direction?.name).toBe("Combined from A + C");
    expect(d.baseCommit).toBe(a!.baseCommit);
    expect(prompts[0]).toContain("### From option A");
    expect(prompts[0]).toContain("### From option C");
    expect(prompts[0]).toContain("Designer's note: calm");
    expect(prompts[0]).toContain("### Overlapping changes");
    expect(prompts[0]).toContain('data-inspa-edit="a"');
    expect(prompts[0]).toContain('data-inspa-edit="c"');
    // B was not ticked: its changes are not in the instruction.
    expect(prompts[0]).not.toContain('data-inspa-edit="b"');
    expect(git(repo, "log", "-1", "--format=%s", d.branch)).toContain("Make the summary stand out");
    expect(await readFile(path.join(d.worktree, "src/App.tsx"), "utf8")).toContain("data-inspa-edit");

    // A Retry of the combined option gets the same instruction and keeps its label.
    const rr = await regenerateVariant({ root: repo, variants: r.variants, id: d.id, task, agent: spy, startDevServer: start });
    expect(prompts[1]).toBe(prompts[0]);
    expect(rr.variants[3]!.combinedFrom).toEqual(["a", "c"]);
    await cleanupVariants({ root: repo, variants: rr.variants });
    expect(git(repo, "branch", "--list", "inspa/*")).toBe("");
  });
});
