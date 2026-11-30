/**
 * Which locked elements (`.inspa/controls.json`, `file:line`) a change between two commits touches: core's
 * `touchedLocks` (the edit runner's Ask-first check) fed from `git show` and `git diff`. Used by acting MCP tools
 * that apply a change made elsewhere (pick_option applies an option branch) to refuse before anything lands.
 */
import { touchedLocks, type ChangedFile } from "@inspa/core";
import { execFile } from "node:child_process";

function git(root: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((done) =>
    execFile("git", args, { cwd: root, maxBuffer: 32 * 1024 * 1024 }, (err, out) => done({ ok: !err, out: String(out ?? "") })),
  );
}

/** The locks among `locks` that `base..head` changes in `files` (root-relative), in `locks`' order. */
export async function locksTouchedBetween(root: string, base: string, head: string, files: readonly string[], locks: readonly string[]): Promise<string[]> {
  const lockedFiles = new Set(locks.map((l) => /^(.+):\d+$/.exec(l)?.[1]).filter((f): f is string => !!f));
  const changed = new Map<string, ChangedFile>();
  for (const f of files) {
    if (!lockedFiles.has(f)) continue;
    const before = await git(root, ["show", `${base}:${f}`]);
    const diff = await git(root, ["diff", "--no-color", "--no-ext-diff", "-U0", base, head, "--", f]);
    const at = diff.out.indexOf("\n@@");
    changed.set(f, { before: before.ok ? before.out : null, hunks: diff.ok && at >= 0 ? diff.out.slice(at + 1) : null });
  }
  return touchedLocks(locks, changed);
}
