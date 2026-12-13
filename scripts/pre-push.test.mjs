import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { changedFiles } from "./format-changed.mjs";
import { LINTED, selectFiles } from "./pre-push.mjs";

const repos = [];
afterEach(() => {
  for (const dir of repos.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd, ...args) {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

function write(dir, file, text) {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

describe("pre-push file selection", () => {
  it("lints JS/TS only and format-checks JS/TS/JSON", () => {
    const files = ["a.ts", "b.tsx", "c.mjs", "d.cjs", "e.jsx", "f.json", "g.jsonc", "h.mts"];
    expect(selectFiles(files)).toEqual({ lint: ["a.ts", "b.tsx", "c.mjs", "d.cjs", "e.jsx", "h.mts"], format: files });
    expect(LINTED.test("notes.md")).toBe(false);
    expect(LINTED.test("styles.css")).toBe(false);
  });

  it("selects only what the branch changed since the merge base: edits, new and untracked files, no deletions", () => {
    const dir = mkdtempSync(join(tmpdir(), "inspa-pre-push-"));
    repos.push(dir);
    git(dir, "init", "-q", "-b", "main");
    write(dir, "keep.ts", "export const a = 1;\n");
    write(dir, "edit.ts", "export const b = 1;\n");
    write(dir, "gone.ts", "export const c = 1;\n");
    write(dir, "README.md", "hi\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "-b", "pr");
    write(dir, "edit.ts", "export const b = 2;\n");
    write(dir, "added.json", "{}\n");
    write(dir, "README.md", "changed\n");
    git(dir, "rm", "-q", "gone.ts");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "pr");
    // main moving on after the branch point must not pull its files into the branch's list.
    git(dir, "checkout", "-q", "main");
    write(dir, "later-on-main.ts", "export const d = 1;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "main moves");
    git(dir, "checkout", "-q", "pr");
    write(dir, "untracked.mjs", "export {};\n");

    const { files } = changedFiles({ cwd: dir, base: "main" });
    expect(files).toEqual(["added.json", "edit.ts", "untracked.mjs"]);
    expect(selectFiles(files).lint).toEqual(["edit.ts", "untracked.mjs"]);
  });
});
