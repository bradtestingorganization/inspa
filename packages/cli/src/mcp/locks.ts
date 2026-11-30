/**
 * Which locked elements (`.inspa/controls.json`, `file:line`) a change touches: core's `touchedLocks` (the edit
 * runner's Ask-first check) fed from `git show` and `git diff`. Acting MCP tools use it to refuse before anything
 * lands (#143): pick_option checks the option's `base..branch`; record_step and handoff check the edits not yet
 * recorded as a step (the working tree against the design session's current step, else HEAD). The designer's own
 * edits in Inspa are steps already, so they never count.
 */
import { listSessions, touchedLocks, type ChangedFile, type Session } from "@inspa/core";
import { execFile } from "node:child_process";

/** The refusal for a locked element: the edit runner's sentence (core `edit/run.ts`). */
export function lockedRefusal(locked: string): string {
  return `${locked} is locked from the agent. Unlock it in Inspa (L, or the agent menu in the dock) to change it.`;
}

/** The refusal for a change that touches locks: which ones (clipped), the edit runner's sentence, what didn't happen. */
export function lockedChangeRefusal(what: string, locked: readonly string[], outcome: string): string {
  const list = locked.map((l) => (l.length > 200 ? `${l.slice(0, 199)}…` : l)).join(", ");
  return `${what} ${locked.length === 1 ? "a locked element" : "locked elements"} (${list}). ${lockedRefusal(locked[0]!)} ${outcome}`;
}

function git(root: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((done) =>
    execFile("git", args, { cwd: root, maxBuffer: 32 * 1024 * 1024 }, (err, out) => done({ ok: !err, out: String(out ?? "") })),
  );
}

/** The locks among `locks` that `base..head` changes in `files` (root-relative); `head` null is the working tree. */
export async function locksTouchedBetween(
  root: string,
  base: string,
  head: string | null,
  files: readonly string[],
  locks: readonly string[],
): Promise<string[]> {
  const lockedFiles = new Set(locks.map((l) => /^(.+):\d+$/.exec(l)?.[1]).filter((f): f is string => !!f));
  const changed = new Map<string, ChangedFile>();
  for (const f of files) {
    if (!lockedFiles.has(f)) continue;
    // `./`: relative to the project root, which may be a folder inside the repository (paths and locks are).
    const before = await git(root, ["show", `${base}:./${f}`]);
    const diff = await git(root, ["diff", "--no-color", "--no-ext-diff", "-U0", base, ...(head ? [head] : []), "--", f]);
    const at = diff.out.indexOf("\n@@");
    changed.set(f, { before: before.ok ? before.out : null, hunks: diff.ok && at >= 0 ? diff.out.slice(at + 1) : null });
  }
  return touchedLocks(locks, changed);
}

/** The commit the edits not yet recorded are measured from: the newest design session's current step on HEAD, else HEAD. */
async function lastStep(root: string): Promise<string | undefined> {
  const head = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (!head.ok) return undefined;
  const h = head.out.trim();
  const when = (x: Session) => (x.activeAt && x.activeAt > x.createdAt ? x.activeAt : x.createdAt);
  const session = (await listSessions(root).catch(() => [] as Session[]))
    .filter((x) => x.base === h)
    .sort((a, b) => when(a).localeCompare(when(b)))
    .pop();
  return session?.checkpoints[session.cur]?.sha ?? h;
}

/** The locks among `locks` that the working tree's edits since the last recorded step change. */
export async function locksTouchedSinceStep(root: string, locks: readonly string[]): Promise<string[]> {
  if (!locks.length) return [];
  const base = await lastStep(root);
  if (!base) return [];
  // `--relative`: project-relative paths, only inside the project (it may be a folder inside the repository).
  const names = await git(root, ["diff", "--name-only", "--no-renames", "--relative", base]);
  if (!names.ok) return [];
  return locksTouchedBetween(root, base, null, names.out.split("\n").filter(Boolean), locks);
}
