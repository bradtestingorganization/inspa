// A committed git copy of examples/ledgerly, built once per test file and copied per test (#432).
//
// Most CLI integration tests start from "examples/ledgerly in a fresh git repo". Copying the demo and running
// `git init` + `git add` + `git commit` for every test was a large share of their time; copying an already
// committed template (a plain file copy, .git included) gives each test the same private repo for less.
//
// The copy must not race anything (#629): on the Mac runner a copy once failed with ENOENT on
// `<dir>/.git/objects`. The template's git commands therefore turn off everything git may start in the
// background after a commit (auto gc / maintenance, which repack and delete loose objects; the fsmonitor
// daemon), and a copy that still fails is cleared and retried a few times before giving up.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll } from "vitest";

const invoices = fileURLToPath(new URL("../../../../examples/ledgerly/", import.meta.url));

/** git config for the template: nothing runs in the background to change `.git` while tests copy it. */
const QUIET_GIT = ["-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "core.fsmonitor=false", "-c", "user.name=t", "-c", "user.email=t@example.com"];

/**
 * Copy `src` to `dest` recursively; on a transient error (ENOENT/EBUSY/EAGAIN/ENOTEMPTY), clear `dest` and
 * try again, up to `attempts` times in all. `copy` is injectable for tests.
 */
export function copyTreeWithRetry(
  src: string,
  dest: string,
  attempts = 3,
  copy: (src: string, dest: string) => void = (s, d) => cpSync(s, d, { recursive: true }),
): void {
  for (let i = 1; ; i++) {
    try {
      copy(src, dest);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "";
      if (i >= attempts || !["ENOENT", "EBUSY", "EAGAIN", "ENOTEMPTY"].includes(code)) {
        throw new Error(`copying test template ${src} to ${dest} failed after ${i} attempt(s): ${(e as Error).message}`, { cause: e });
      }
      rmSync(dest, { recursive: true, force: true });
    }
  }
}

/**
 * Register beforeAll/afterAll hooks in the current scope and return `fresh()`, which makes a new temp directory
 * (named `<prefix>…`) holding its own committed copy of the demo, and returns its path. The caller removes it.
 */
export function useLedgerlyRepo(prefix: string): () => string {
  let templateDir: string | undefined;
  beforeAll(() => {
    templateDir = mkdtempSync(join(tmpdir(), `${prefix}tpl-`));
    cpSync(invoices, templateDir, {
      recursive: true,
      filter: (src) => !/[\\/](node_modules|dist)([\\/]|$)/.test(src.slice(invoices.length - 1)),
    });
    const git = (...a: string[]) => execFileSync("git", [...QUIET_GIT, ...a], { cwd: templateDir, stdio: "pipe" });
    git("init", "-q");
    // Stored in the repo too, so git run later in each copy (by the tests and the code under test) stays quiet.
    git("config", "gc.auto", "0");
    git("config", "maintenance.auto", "false");
    git("config", "core.fsmonitor", "false");
    git("add", ".");
    git("commit", "-q", "-m", "init");
  });
  afterAll(() => {
    if (templateDir) rmSync(templateDir, { recursive: true, force: true });
  });
  return () => {
    if (!templateDir) throw new Error("useLedgerlyRepo(): call fresh() inside a test or hook");
    const dir = mkdtempSync(join(tmpdir(), prefix));
    copyTreeWithRetry(templateDir, dir);
    return dir;
  };
}
