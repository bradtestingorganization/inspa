/**
 * Visual only (#239): a change that is not on disk yet (a picked option, a kept preview) held for approval on its own
 * ref (`holdPatch`, `holdBehaviourStep`), then landed or refused by the Ask first path (#142). Also the one reading
 * of a step's files for the Visual only check (`edit/behaviour.ts`).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_ASK_FIRST } from "../controls.js";
import { SessionConflictError } from "../session/session.js";
import { behaviourChangeOf, fileChangesOf } from "./behaviour.js";
import { HeldRunError, holdPatch, landHeldRun, listHeldRuns } from "./held-runs.js";
import { askFirst } from "../guardrails/ask-first.js";
import { holdBehaviourStep, optionAskFirst } from "./hold-step.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
const gitBuf = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd });

const BUTTON = 'export function Button() {\n  return <button className="btn">Go</button>;\n}\n';
const SORTED = `${BUTTON}const sorted = (rows: number[]) => [...rows].sort();\n`;

let top: string;
let root: string;

/** The change from BUTTON to `next` in `file` (root-relative), as `variantPatch` makes it, on a branch. */
function patchTo(file: string, next: string): Buffer {
  git(top, "checkout", "-q", "-b", "option");
  writeFileSync(path.join(root, file), next);
  git(top, "commit", "-q", "-am", "option");
  const patch = gitBuf(root, "diff", "--binary", "--no-renames", "--no-color", "--no-ext-diff", "main", "option", "--", ".");
  git(top, "checkout", "-q", "main");
  return patch;
}

beforeEach(() => {
  top = mkdtempSync(path.join(tmpdir(), "inspa-hold-step-"));
  // The app is in a subfolder of the repo, so paths go from top-relative to root-relative.
  root = path.join(top, "app");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src/Button.tsx"), BUTTON);
  git(top, "init", "-q", "-b", "main");
  git(top, "config", "user.email", "t@example.com");
  git(top, "config", "user.name", "T");
  git(top, "config", "commit.gpgsign", "false");
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "init");
});

afterEach(() => rmSync(top, { recursive: true, force: true }));

describe("holdPatch", () => {
  it("holds the change on its own ref without touching the files, HEAD or the index; landing writes it", async () => {
    const patch = patchTo("src/Button.tsx", SORTED);
    const head = git(top, "rev-parse", "HEAD");
    const held = await holdPatch(
      root,
      { id: "pick-1", at: "2026-11-29T00:00:00.000Z", prompt: "sort", reasons: ["behaviour"], step: { kind: "variant" } },
      patch,
    );
    expect(held).toEqual({ ref: "refs/inspa/runs/pick-1", files: ["src/Button.tsx"] });
    expect(readFileSync(path.join(root, "src/Button.tsx"), "utf8")).toBe(BUTTON);
    expect(git(top, "rev-parse", "HEAD")).toBe(head);
    expect(git(top, "status", "--porcelain")).toBe("");
    expect(await listHeldRuns(root)).toEqual([expect.objectContaining({ id: "pick-1", files: ["src/Button.tsx"], step: { kind: "variant" } })]);

    const landed = await landHeldRun(root, "pick-1");
    expect(landed.files).toEqual(["src/Button.tsx"]);
    expect(readFileSync(path.join(root, "src/Button.tsx"), "utf8")).toBe(SORTED);
    expect(await listHeldRuns(root)).toEqual([]);
  });

  it("applies onto the files as they are now (3-way), so a hand edit elsewhere in the file stays", async () => {
    const patch = patchTo("src/Button.tsx", SORTED);
    const hand = BUTTON.replace("export function Button", "// hand edit\nexport function Button");
    writeFileSync(path.join(root, "src/Button.tsx"), hand);
    await holdPatch(root, { id: "pick-2", at: "2026-11-29T00:00:00.000Z", prompt: "sort", reasons: ["behaviour"] }, patch);
    expect(readFileSync(path.join(root, "src/Button.tsx"), "utf8")).toBe(hand);
    await landHeldRun(root, "pick-2");
    expect(readFileSync(path.join(root, "src/Button.tsx"), "utf8")).toBe(`${hand}const sorted = (rows: number[]) => [...rows].sort();\n`);
  });

  it("refuses a patch that clashes with the files (conflict, root-relative files) and holds nothing", async () => {
    const patch = patchTo("src/Button.tsx", SORTED.replace("Go", "Sort"));
    writeFileSync(path.join(root, "src/Button.tsx"), BUTTON.replace("Go", "Stop"));
    const refused = holdPatch(root, { id: "pick-3", at: "2026-11-29T00:00:00.000Z", prompt: "sort", reasons: ["behaviour"] }, patch);
    await expect(refused).rejects.toBeInstanceOf(HeldRunError);
    await expect(refused).rejects.toMatchObject({ reason: "conflict", files: ["src/Button.tsx"] });
    expect(await listHeldRuns(root)).toEqual([]);
    expect(readFileSync(path.join(root, "src/Button.tsx"), "utf8")).toBe(BUTTON.replace("Go", "Stop"));
  });
});

describe("holdBehaviourStep", () => {
  const behaviourChange = { reasons: ['src/Button.tsx: sorting/logic: "const sorted = …"'] };

  it("holds with reason behaviour; the run names it and the step keeps its kind and flag", async () => {
    const patch = patchTo("src/Button.tsx", SORTED);
    const needs = await holdBehaviourStep({
      root,
      patch,
      files: ["src/Button.tsx"],
      step: { kind: "variant", prompt: "sort the rows", summary: "option B" },
      verdict: { needsApproval: true, reasons: ["behaviour"] },
      change: { files: ["src/Button.tsx"], behaviour: behaviourChange.reasons },
      rules: { ...DEFAULT_ASK_FIRST, maxFiles: 7 },
      idPrefix: "pick",
    });
    expect(needs).toMatchObject({ id: expect.stringMatching(/^pick-[0-9a-f-]{36}$/), reasons: ["behaviour"], maxFiles: 7 });
    expect(needs.ref).toBe(`refs/inspa/runs/${needs.id}`);
    const [run] = await listHeldRuns(root);
    expect(run).toMatchObject({ id: needs.id, prompt: "sort the rows", reasons: ["behaviour"], files: ["src/Button.tsx"] });
    expect(run!.summary).toBe(
      'option B\n\nHeld for your approval before it lands: it changes how the app behaves, and Visual only is on: src/Button.tsx: sorting/logic: "const sorted = …". Approve to keep it, or reject to drop it.',
    );
    expect(run!.step).toEqual({ kind: "variant", prompt: "sort the rows", summary: "option B", behaviourChange });
  });

  it("turns a clash into a SessionConflictError, as a pick that does not apply is refused", async () => {
    const patch = patchTo("src/Button.tsx", SORTED.replace("Go", "Sort"));
    writeFileSync(path.join(root, "src/Button.tsx"), BUTTON.replace("Go", "Stop"));
    const refused = holdBehaviourStep({
      root,
      patch,
      files: ["src/Button.tsx"],
      step: { kind: "prompt" },
      verdict: { needsApproval: true, reasons: ["behaviour"] },
      change: { files: ["src/Button.tsx"], behaviour: behaviourChange.reasons },
      rules: DEFAULT_ASK_FIRST,
      idPrefix: "preview",
    });
    await expect(refused).rejects.toBeInstanceOf(SessionConflictError);
    await expect(refused).rejects.toMatchObject({ files: ["src/Button.tsx"] });
  });
});

describe("optionAskFirst (#848)", () => {
  const controls = { approval: { ...DEFAULT_ASK_FIRST, newDependencies: true }, locks: [] as string[], visualOnly: true };
  const PKG = JSON.stringify({ name: "app", dependencies: { react: "^19.0.0" } }, null, 2) + "\n";
  const sortFlag = { reasons: ['src/Button.tsx: sorting/logic: "const sorted = …"'] };

  /** An option branch from main that writes `files` (root-relative → text); returns it as a picked option. */
  function option(files: Record<string, string>, behaviourChange?: { reasons: string[] }) {
    const baseCommit = git(top, "rev-parse", "HEAD").trim();
    git(top, "checkout", "-q", "-b", "inspa/opt-b");
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), text);
    }
    git(top, "add", "-A");
    git(top, "commit", "-q", "-m", "option");
    git(top, "checkout", "-q", "main");
    return { baseCommit, branch: "inspa/opt-b", changedFiles: Object.keys(files).sort(), ...(behaviourChange ? { behaviourChange } : {}) };
  }

  function commitPkg() {
    writeFileSync(path.join(root, "package.json"), PKG);
    git(top, "add", "-A");
    git(top, "commit", "-q", "-m", "pkg");
  }

  it("holds a pick that adds a dependency with reasons [dependency] and names it; held, the run and answer carry it", async () => {
    commitPkg();
    const v = option({ "package.json": PKG.replace('"react": "^19.0.0"', '"react": "^19.0.0",\n    "left-pad": "^1.3.0"') });
    const { verdict, change } = await optionAskFirst(root, v, controls);
    expect(verdict).toEqual({ needsApproval: true, reasons: ["dependency"] });
    expect(change.dependencies).toEqual(["left-pad"]);
    const needs = await holdBehaviourStep({
      root,
      patch: gitBuf(root, "diff", "--binary", "--no-renames", "--no-color", "--no-ext-diff", v.baseCommit, `refs/heads/${v.branch}`, "--", "."),
      files: v.changedFiles,
      step: { kind: "variant", prompt: "add left-pad", summary: "option B" },
      verdict,
      change,
      rules: DEFAULT_ASK_FIRST,
      idPrefix: "pick",
    });
    expect(needs).toMatchObject({ reasons: ["dependency"], dependencies: ["left-pad"], maxFiles: 20 });
    expect(readFileSync(path.join(root, "package.json"), "utf8")).toBe(PKG);
    const [run] = await listHeldRuns(root);
    expect(run).toMatchObject({ reasons: ["dependency"], dependencies: ["left-pad"], files: ["package.json"] });
    expect(run!.summary).toContain("it adds a dependency: left-pad");
    expect(run!.step).toEqual({ kind: "variant", prompt: "add left-pad", summary: "option B" });
  });

  it("a version bump of a package already there is not a new dependency", async () => {
    commitPkg();
    const v = option({ "package.json": PKG.replace("^19.0.0", "^19.1.0") });
    expect((await optionAskFirst(root, v, controls)).verdict).toEqual({ needsApproval: false, reasons: [] });
  });

  it("holds a pick that touches a locked element with reasons [locked]", async () => {
    const v = option({ "src/Button.tsx": BUTTON.replace(">Go<", ">Send<") });
    const { verdict, change } = await optionAskFirst(root, v, { ...controls, locks: ["src/Button.tsx:2"] });
    expect(verdict).toEqual({ needsApproval: true, reasons: ["locked"] });
    expect(change.locked).toEqual(["src/Button.tsx:2"]);
    // Line 1 declares the component: that lock is on all of it. A lock elsewhere, and the rule turned off, let it land.
    expect((await optionAskFirst(root, v, { ...controls, locks: ["src/Button.tsx:1"] })).verdict.reasons).toEqual(["locked"]);
    const other = await optionAskFirst(root, v, { ...controls, locks: ["src/Button.tsx:3"] });
    expect(other.verdict.reasons).toEqual([]);
    const off = await optionAskFirst(root, v, { ...controls, locks: ["src/Button.tsx:2"], approval: { ...DEFAULT_ASK_FIRST, lockedElements: false } });
    expect(off.verdict.needsApproval).toBe(false);
  });

  it("holds a pick of maxFiles + 1 files with reasons [files]; a visual 1-file pick still lands", async () => {
    const files = Object.fromEntries(Array.from({ length: DEFAULT_ASK_FIRST.maxFiles + 1 }, (_, i) => [`src/s${i}.css`, `.a${i}{color:red}`]));
    const big = option(files);
    expect((await optionAskFirst(root, big, controls)).verdict).toEqual({ needsApproval: true, reasons: ["files"] });
    git(top, "branch", "-q", "-D", "inspa/opt-b");
    const small = option({ "src/Button.tsx": BUTTON.replace("btn", "btn btn-primary") });
    expect((await optionAskFirst(root, small, controls)).verdict).toEqual({ needsApproval: false, reasons: [] });
  });

  it("a behaviour pick gives [behaviour], and [files, behaviour] when it is also too big; Visual only off lets it land", async () => {
    const one = option({ "src/Button.tsx": SORTED }, sortFlag);
    expect((await optionAskFirst(root, one, controls)).verdict).toEqual({ needsApproval: true, reasons: ["behaviour"] });
    expect((await optionAskFirst(root, one, { ...controls, visualOnly: false })).verdict.needsApproval).toBe(false);
    git(top, "branch", "-q", "-D", "inspa/opt-b");
    const files = Object.fromEntries(Array.from({ length: DEFAULT_ASK_FIRST.maxFiles }, (_, i) => [`src/s${i}.css`, `.a${i}{}`]));
    const big = option({ ...files, "src/Button.tsx": SORTED }, sortFlag);
    const { verdict, change } = await optionAskFirst(root, big, controls);
    expect(verdict).toEqual({ needsApproval: true, reasons: ["files", "behaviour"] });
    expect(askFirst(DEFAULT_ASK_FIRST, change, { visualOnly: true })).toEqual(verdict);
  });

  it("refuses to hold a change the rules let through", async () => {
    await expect(
      holdBehaviourStep({
        root,
        patch: Buffer.from("x"),
        files: ["src/Button.tsx"],
        step: { kind: "variant" },
        verdict: { needsApproval: false, reasons: [] },
        change: { files: ["src/Button.tsx"] },
        rules: DEFAULT_ASK_FIRST,
        idPrefix: "pick",
      }),
    ).rejects.toThrow(/Only a change the ask-first rules stop is held/);
  });
});

describe("fileChangesOf / behaviourChangeOf", () => {
  it("reads a new, a changed, a too-large and a deleted file as the edit runner and options both do", () => {
    writeFileSync(path.join(root, "src/big.css"), "x");
    const contents = { before: { "src/Button.tsx": BUTTON }, after: { "src/Button.tsx": SORTED, "src/New.css": ".a{}" } };
    const files = ["src/Button.tsx", "src/New.css", "src/big.css", "src/Gone.tsx"];
    expect(fileChangesOf(root, files, contents)).toEqual([
      { file: "src/Button.tsx", before: BUTTON, after: SORTED },
      { file: "src/New.css", before: null, after: ".a{}" },
      { file: "src/big.css", before: null, after: null, unread: true },
      { file: "src/Gone.tsx", before: "", after: null },
    ]);
    const flag = behaviourChangeOf(root, files, contents);
    expect(flag!.reasons.some((r) => r.startsWith("src/Button.tsx: "))).toBe(true);
    expect(flag!.reasons.some((r) => r.startsWith("src/Gone.tsx: removes the code file"))).toBe(true);
    expect(flag!.reasons.some((r) => r.includes(".css"))).toBe(false);
    expect(behaviourChangeOf(root, ["src/New.css"], contents)).toBeUndefined();
  });
});

it("a picked version that changes a part used elsewhere too waits for only here or everywhere", async () => {
  writeFileSync(path.join(root, "src/App.tsx"), 'import { Button } from "./Button";\nexport const App = () => <p><Button /><Button /></p>;\n');
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "two uses");
  const baseCommit = git(top, "rev-parse", "HEAD").trim();
  patchTo("src/Button.tsx", BUTTON.replace('"btn"', '"btn big"'));
  const v = { baseCommit, branch: "option", changedFiles: ["src/Button.tsx"] };
  const rules = { approval: DEFAULT_ASK_FIRST, locks: [], visualOnly: true };
  const asked = await optionAskFirst(root, v, rules, { element: true });
  expect(asked.verdict.reasons).toEqual(["shared"]);
  expect(asked.change.shared).toMatchObject([{ name: "Button", places: 2 }]);
  expect((await optionAskFirst(root, v, rules)).verdict.needsApproval).toBe(false);
});
