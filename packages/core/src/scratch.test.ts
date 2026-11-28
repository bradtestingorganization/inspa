import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  acquireProjectLock,
  ensureScratchDir,
  isPidAlive,
  lockFile,
  ProjectLockedError,
  readProjectLock,
  SCRATCH_GITIGNORE,
} from "./scratch.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "inspa-scratch-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("ensureScratchDir", () => {
  it("creates .inspa/ with a self-ignoring .gitignore, so git status stays clean", async () => {
    execFileSync("git", ["init", "--quiet", dir]);
    writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
    const scratch = await ensureScratchDir(dir);
    expect(scratch).toBe(path.join(dir, ".inspa"));
    expect(readFileSync(path.join(scratch, ".gitignore"), "utf8")).toBe(SCRATCH_GITIGNORE);
    mkdirSync(path.join(scratch, "worktrees", "x"), { recursive: true });
    writeFileSync(path.join(scratch, "worktrees", "x", "a.txt"), "hi");
    writeFileSync(path.join(scratch, "lock"), "{}");
    const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(status.trim()).toBe("?? .gitignore"); // only the user's own file
    // The user's .gitignore and .git/info/exclude are untouched.
    expect(readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe("node_modules/\n");
    const exclude = path.join(dir, ".git", "info", "exclude");
    if (existsSync(exclude)) expect(readFileSync(exclude, "utf8")).not.toContain(".inspa");
  });

  it("repairs a modified .gitignore and is idempotent", async () => {
    await ensureScratchDir(dir);
    writeFileSync(path.join(dir, ".inspa", ".gitignore"), "");
    await ensureScratchDir(dir);
    await ensureScratchDir(dir);
    expect(readFileSync(path.join(dir, ".inspa", ".gitignore"), "utf8")).toBe(SCRATCH_GITIGNORE);
  });
});

describe("project lock", () => {
  it("writes pid + port + url, and release removes it", async () => {
    const lock = await acquireProjectLock(dir, {
      pid: 111,
      isAlive: () => true,
    });
    expect(readProjectLock(dir)).toMatchObject({ pid: 111 });
    await lock.update({ port: 4400, url: "http://127.0.0.1:4400/" });
    expect(readProjectLock(dir)).toMatchObject({
      pid: 111,
      port: 4400,
      url: "http://127.0.0.1:4400/",
    });
    lock.release();
    lock.release(); // idempotent
    expect(existsSync(lockFile(dir))).toBe(false);
  });

  it("refuses a second session while the holder is alive, naming it", async () => {
    const first = await acquireProjectLock(dir, {
      pid: 111,
      isAlive: () => true,
    });
    await first.update({ port: 4400, url: "http://127.0.0.1:4400/" });
    const err = await acquireProjectLock(dir, {
      pid: 222,
      isAlive: () => true,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect((err as ProjectLockedError).holder.pid).toBe(111);
    expect(String(err)).toMatch(/already running .*pid 111, http:\/\/127\.0\.0\.1:4400\//);
    expect(readProjectLock(dir)?.pid).toBe(111); // untouched
  });

  it("takes over a stale lock from a dead pid", async () => {
    await acquireProjectLock(dir, { pid: 111 });
    const lock = await acquireProjectLock(dir, {
      pid: 222,
      isAlive: (p) => p !== 111,
    });
    expect(readProjectLock(dir)?.pid).toBe(222);
    lock.release();
  });

  it("takes over a corrupt lock file", async () => {
    mkdirSync(path.join(dir, ".inspa"));
    writeFileSync(lockFile(dir), "not json");
    const lock = await acquireProjectLock(dir, {
      pid: 333,
      isAlive: () => true,
    });
    expect(readProjectLock(dir)?.pid).toBe(333);
    lock.release();
  });

  it("release does not delete a lock someone else took over", async () => {
    const mine = await acquireProjectLock(dir, { pid: 111 });
    await acquireProjectLock(dir, { pid: 222, isAlive: () => false });
    mine.release();
    expect(readProjectLock(dir)?.pid).toBe(222);
  });

  it("isPidAlive: true for this process, false for nonsense", () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(0)).toBe(false);
    expect(isPidAlive(-5)).toBe(false);
    expect(isPidAlive(2 ** 31 - 2)).toBe(false);
  });
});
