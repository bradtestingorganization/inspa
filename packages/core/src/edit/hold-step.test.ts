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
import { holdBehaviourStep, holdsForBehaviour } from "./hold-step.js";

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
      behaviourChange,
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
      behaviourChange,
      rules: DEFAULT_ASK_FIRST,
      idPrefix: "preview",
    });
    await expect(refused).rejects.toBeInstanceOf(SessionConflictError);
    await expect(refused).rejects.toMatchObject({ files: ["src/Button.tsx"] });
  });
});

describe("holdsForBehaviour", () => {
  it("holds only a change that is flagged, while Visual only is on", () => {
    expect(holdsForBehaviour(true, { reasons: ["x"] })).toBe(true);
    expect(holdsForBehaviour(false, { reasons: ["x"] })).toBe(false);
    expect(holdsForBehaviour(true, undefined)).toBe(false);
    expect(holdsForBehaviour(true, { reasons: [] })).toBe(false);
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
