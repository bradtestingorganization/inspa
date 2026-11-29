// Flow-level options, engine half (#258): a pick or a mix keeps the options that lost as draft takes
// (`keepRejectedOptions`, #232) before their branches are cleaned up.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeAgent } from "./agent/fake.js";
import type { EditTask } from "./agent/types.js";
import type { DevServerStarter } from "./devserver.js";
import type { KeepRejectedOptionsResult } from "./draft-options.js";
import { createSession, type Session } from "./session/session.js";
import { cleanupVariants, continueWithVariant, createVariants, liveVariantIds, type Variant } from "./variants.js";
import { mixParts, rejectedOptionsInput, type KeepableVariant } from "./variants-keep.js";

const FIXTURE = fileURLToPath(new URL("../test/fixtures/basic", import.meta.url));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const task: EditTask = { prompt: "Make the summary stand out", context: { target: { file: "src/App.tsx", line: 7, component: "App" } } };
const starter: DevServerStarter = async ({ port }) => ({ url: `http://localhost:${port}/`, stop: async () => undefined });

const opt = (letter: string, extra: Partial<KeepableVariant> = {}): KeepableVariant => ({
  id: `flow-${letter}`,
  letter,
  branch: `inspa/flow-${letter}`,
  baseCommit: "abc123",
  ...extra,
});

describe("mixParts (#258)", () => {
  it("names each section after the file a combine change line took from an option", () => {
    expect(
      mixParts({
        combinedFrom: ["a", "c"],
        direction: {
          name: "Combined from A + C",
          changes: ["A: src/flow/Header.tsx: lines 3–5", "A: src/flow/Header.tsx: lines 9", "C: src/flow/Table.tsx: whole file"],
        },
      }),
    ).toEqual([
      { letter: "a", section: "Header" },
      { letter: "c", section: "Table" },
    ]);
  });

  it("gives an option it was combined from with no change line one 'changes' section", () => {
    expect(mixParts({ combinedFrom: ["b", "c"], direction: { name: "Combined", changes: ["B: src/App.tsx: lines 1"] } })).toEqual([
      { letter: "b", section: "App" },
      { letter: "c", section: "changes" },
    ]);
  });
});

describe("rejectedOptionsInput (#258)", () => {
  const input = { name: "onboarding", prompt: "Make onboarding calmer" };

  it("a single pick lists every option with its direction and picks its letter", () => {
    const a = opt("a", { direction: { name: "Stat-first", changes: ["two cards"] } });
    const b = opt("b", { summary: "Big preview\nmore text" });
    const c = opt("c");
    expect(rejectedOptionsInput(b, [a, b, c], { ...input, why: " 3 votes to 1 " })).toEqual({
      name: "onboarding",
      prompt: "Make onboarding calmer",
      options: [
        { letter: "a", baseCommit: "abc123", branch: "inspa/flow-a", direction: { name: "Stat-first", changes: ["two cards"] } },
        { letter: "b", baseCommit: "abc123", branch: "inspa/flow-b", direction: "Big preview" },
        { letter: "c", baseCommit: "abc123", branch: "inspa/flow-c" },
      ],
      picked: "b",
      why: "3 votes to 1",
    });
  });

  it("a combined option leaves itself out and picks the mix of sections it used", () => {
    const d = opt("d", {
      combinedFrom: ["a", "c"],
      direction: { name: "Combined from A + C", changes: ["A: src/Header.tsx: lines 1", "C: src/Table.tsx: lines 2"] },
    });
    const keep = rejectedOptionsInput(d, [opt("a"), opt("b"), opt("c"), d], input)!;
    expect(keep.options.map((o) => o.letter)).toEqual(["a", "b", "c"]);
    expect(keep.picked).toEqual({
      mixed: [
        { letter: "a", section: "Header" },
        { letter: "c", section: "Table" },
      ],
    });
  });

  it("nothing to keep: a lone option, or options without a branch's base commit", () => {
    expect(rejectedOptionsInput(opt("a"), [opt("a")], input)).toBeUndefined();
    const { baseCommit: _a, ...noBase } = opt("b");
    expect(rejectedOptionsInput(opt("a"), [opt("a"), noBase], input)).toBeUndefined();
  });

  it("a mix whose sources are gone keeps the others against a plain pick of the combined option", () => {
    const d = opt("d", { combinedFrom: ["x"], direction: { name: "Combined", changes: [] } });
    const keep = rejectedOptionsInput(d, [opt("a"), d], input)!;
    expect(keep.picked).toBe("d");
    expect(keep.options.map((o) => o.letter)).toEqual(["a", "d"]);
  });
});

describe("continueWithVariant keepRejected (#258)", () => {
  let templateDir: string;
  let template: string;
  let dir: string;
  let repo: string;
  let s: Session;

  beforeAll(async () => {
    templateDir = await mkdtemp(path.join(tmpdir(), "inspa-keep-tpl-"));
    template = path.join(templateDir, "repo");
    await cp(FIXTURE, template, { recursive: true });
    git(template, "init", "-q", "-b", "main");
    git(template, "config", "user.email", "test@example.com");
    git(template, "config", "user.name", "Test");
    git(template, "config", "commit.gpgsign", "false");
    git(template, "add", "-A");
    git(template, "commit", "-q", "-m", "init");
  });

  afterAll(async () => {
    await rm(templateDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "inspa-keep-"));
    repo = path.join(dir, "repo");
    await cp(template, repo, { recursive: true });
    s = await createSession(repo, { name: "Keep test" });
  });

  afterEach(async () => {
    for (const id of liveVariantIds()) await cleanupVariants({ root: repo, variants: [{ id, branch: "", worktree: "" }] });
    await rm(dir, { recursive: true, force: true });
  });

  const make = () => createVariants({ root: repo, n: 3, slug: "summary", task, agent: new FakeAgent(), startDevServer: starter });
  const branches = () => git(repo, "branch", "--list", "inspa/*");

  it("a single pick keeps the other options as rejected takes, then removes every branch", async () => {
    const variants = await make();
    let kept: KeepRejectedOptionsResult | undefined;
    await continueWithVariant({ session: s, variant: variants[1]!, variants, prompt: task.prompt, keepRejected: { name: "summary", done: (k) => (kept = k) } });
    expect(kept!.takes.map((t) => [t.letter, t.verdict])).toEqual([
      ["A", "rejected"],
      ["B", "picked"],
      ["C", "rejected"],
    ]);
    expect(existsSync(path.join(repo, "inspa/drafts/summary/A/src/App.tsx"))).toBe(true);
    expect(existsSync(path.join(repo, "inspa/drafts/summary/C/src/App.tsx"))).toBe(true);
    expect(existsSync(path.join(repo, "inspa/drafts/summary/B"))).toBe(false);
    const intent = await readFile(path.join(repo, "inspa/drafts/summary/intent.md"), "utf8");
    expect(intent).toContain(task.prompt);
    expect(intent).toMatch(/status: picked b/i);
    expect(intent).toMatch(/A .*rejected/);
    expect(branches()).toBe("");
  });

  it("a mix keeps only the option none of whose sections it used", async () => {
    const variants = await make();
    const [a, b, c] = variants as [Variant, Variant, Variant];
    // A combined option D, built from A and C (its code is A's here: only its record matters).
    const d: Variant = {
      ...a,
      id: "summary-combined-d",
      letter: "d",
      combinedFrom: ["a", "c"],
      direction: { name: "Combined from A + C", changes: ["A: src/App.tsx: lines 1", "C: src/Summary.tsx: lines 2"] },
    };
    let kept: KeepRejectedOptionsResult | undefined;
    await continueWithVariant({
      session: s,
      variant: d,
      variants: [a, b, c, d],
      prompt: task.prompt,
      keepRejected: { name: "summary", done: (k) => (kept = k) },
    });
    expect(kept!.takes.map((t) => [t.letter, t.verdict])).toEqual([
      ["A", "picked"],
      ["B", "rejected"],
      ["C", "picked"],
    ]);
    expect(existsSync(path.join(repo, "inspa/drafts/summary/B/src/App.tsx"))).toBe(true);
    expect(existsSync(path.join(repo, "inspa/drafts/summary/A"))).toBe(false);
    const intent = await readFile(path.join(repo, "inspa/drafts/summary/intent.md"), "utf8");
    expect(intent).toMatch(/status: picked mix/i);
    expect(intent).toContain("App from A, Summary from C");
    expect(branches()).toBe("");
  });

  it("a keep that fails never fails the pick: the error goes to done and the options are still removed", async () => {
    const variants = await make();
    let error: unknown;
    const cp = await continueWithVariant({
      session: s,
      variant: variants[0]!,
      variants,
      prompt: task.prompt,
      keepRejected: { name: "Not A Name", done: (_k, e) => (error = e) },
    });
    expect(cp.kind).toBe("variant");
    expect(String(error)).toMatch(/Not a draft name/);
    expect(existsSync(path.join(repo, "inspa/drafts"))).toBe(false);
    expect(branches()).toBe("");
  });
});
