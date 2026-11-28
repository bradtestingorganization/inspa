import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { countUncommittedFiles, uncommittedNote } from "./variants.js";

let repo: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });

beforeEach(() => {
  repo = mkdtempSync(path.join(tmpdir(), "inspa-uncommitted-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  writeFileSync(path.join(repo, "a.txt"), "a\n");
  writeFileSync(path.join(repo, "b.txt"), "b\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("countUncommittedFiles (#192)", () => {
  it("is 0 on a clean tree and outside a repo", async () => {
    expect(await countUncommittedFiles(repo)).toBe(0);
    const outside = mkdtempSync(path.join(tmpdir(), "inspa-norepo-"));
    try {
      expect(await countUncommittedFiles(outside)).toBe(0);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("counts modified, staged, renamed and untracked files once each, ignoring Inspa's own .inspa/", async () => {
    writeFileSync(path.join(repo, "a.txt"), "changed\n");
    git("mv", "b.txt", "c.txt");
    writeFileSync(path.join(repo, "new file.txt"), "x\n");
    mkdirSync(path.join(repo, ".inspa", "worktrees"), { recursive: true });
    writeFileSync(path.join(repo, ".inspa", "worktrees", "x"), "x\n");
    expect(await countUncommittedFiles(repo)).toBe(3);
    // From a subfolder too: variants branch from HEAD of the whole repo.
    mkdirSync(path.join(repo, "app"));
    expect(await countUncommittedFiles(path.join(repo, "app"))).toBe(3);
  });

  it("ignores drafts in inspa/drafts/ (#28): every option gets them", async () => {
    mkdirSync(path.join(repo, "inspa", "drafts", "welcome"), { recursive: true });
    writeFileSync(path.join(repo, "inspa", "README.md"), "x\n");
    git("add", "-A");
    git("commit", "-q", "-m", "workspace");
    writeFileSync(path.join(repo, "inspa", "drafts", "welcome", "A.tsx"), "x\n");
    expect(await countUncommittedFiles(repo)).toBe(0);
    writeFileSync(path.join(repo, "inspa", "README.md"), "changed\n");
    expect(await countUncommittedFiles(repo)).toBe(1);
  });

  it("uncommittedNote reads naturally", () => {
    expect(uncommittedNote(0)).toBeUndefined();
    expect(uncommittedNote(1)).toBe("Your uncommitted changes in 1 file are not included (variants start from HEAD).");
    expect(uncommittedNote(4)).toBe("Your uncommitted changes in 4 files are not included (variants start from HEAD).");
  });
});
