/**
 * Guest direct edits on host files (#198, master doc › AG-Runtime "Lease rules" › Locks win: a locked element is
 * never leased; "Multiplayer model" › Code: the host's daemon applies a guest's command as a run or a direct edit).
 *
 * Admission (`guests.ts`) sees the locations a command names, not what its edit removes: deleting or moving a locked
 * element's parent names only the parent, yet takes the locked child with it. So a guest's direct edit runs inside
 * {@link runGuestDirectEdit}, which checks every write the edit is about to make (`commitSource`'s `beforeCommit`
 * hook, `source-resolve.ts`) against the host's locks with the same `touchedLocks` the run path uses. A write that
 * touches a lock is refused before it reaches the disk ({@link GuestLockedError}, naming the lock as the host saved
 * it), and any earlier write of the same edit (a multi-file `edit.structure`) is put back, so the edit writes nothing.
 *
 * Covered: every write that goes through `commitSource`. Each core function behind protocol's guest direct edits
 * (insert, move, structure, text, wrap, unwrap, link) writes only through it; the tests prove it for `edit.structure`
 * and `edit.move`, the others by that construction. Admission's own static check (PR #850, `guests.ts`) refuses these
 * before anything is computed; this is the second layer, on the edit's real diff.
 *
 * The diff is one hunk from the first changed line to the last ({@link changedHunk}): exact for an insert or a
 * delete, wider than the edit for a move (a locked element between a moved element's old and new places counts as
 * touched). That over-refuses and never under-refuses. Above {@link MAX_HUNK_LINES} lines there is no diff and every
 * lock in the file counts.
 */
import { writeFileSync } from "node:fs";
import { touchedLocks } from "./guardrails/ask-first.js";
import { guestLocationKey } from "./guests.js";
import { editRequests, newEditRequest, type EditRequestContext, type SourceCommit } from "./source-resolve.js";

/** Files longer than this (in lines, before or after) get no diff: every lock in them counts as touched. */
export const MAX_HUNK_LINES = 50_000;

/** A guest's direct edit would change an element the host locked. Nothing was written. */
export class GuestLockedError extends Error {
  readonly code = "locked" as const;
  constructor(
    /** The lock, exactly as the host saved it. */
    readonly lock: string,
  ) {
    super(`${lock} is locked by the host. Ask the host to unlock it to change it.`);
    this.name = "GuestLockedError";
  }
}

/**
 * The change from `before` to `after` as one unified-diff hunk: the common first and last lines trimmed, the rest
 * removed and added. Null when either side is longer than {@link MAX_HUNK_LINES}.
 */
export function changedHunk(before: string, after: string): string | null {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length > MAX_HUNK_LINES || b.length > MAX_HUNK_LINES) return null;
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const removed = a.slice(head, a.length - tail);
  const added = b.slice(head, b.length - tail);
  if (!removed.length && !added.length) return "";
  // `-n,0` means "after line n"; otherwise the hunk starts at its first removed line.
  const oldStart = removed.length ? head + 1 : head;
  const newStart = added.length ? head + 1 : head;
  return [`@@ -${oldStart},${removed.length} +${newStart},${added.length} @@`, ...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join("\n");
}

/** The file part of a {@link guestLocationKey} key (`src/app.tsx:12` → `src/app.tsx`). */
const fileOf = (key: string) => key.slice(0, key.lastIndexOf(":"));

/**
 * The host's locks, as saved, that writing `commit.after` over `commit.before` would change. A lock is matched to
 * the file the way admission matches it ({@link guestLocationKey}: `./`, case, symlinks, `file:line:column`); a lock
 * that does not resolve inside the project can't be touched by a write inside it.
 */
export function guestTouchedLocks(root: string, locks: readonly string[], commit: Pick<SourceCommit, "file" | "abs" | "before" | "after">): string[] {
  const key = guestLocationKey(root, `${commit.abs}:1`);
  if (!key) return [];
  const file = fileOf(key);
  const changed = new Map([[commit.file, { before: commit.before, hunks: changedHunk(commit.before, commit.after) }]]);
  const out: string[] = [];
  for (const lock of locks) {
    const k = guestLocationKey(root, lock);
    if (!k || fileOf(k) !== file) continue;
    const line = k.slice(k.lastIndexOf(":") + 1);
    if (touchedLocks([`${commit.file}:${line}`], changed).length) out.push(lock);
  }
  return out;
}

/**
 * Run a guest's direct edit `edit` (a core edit function, or a route handler that calls one) so that it writes
 * nothing when any of its writes would change one of the host's `locks`: it rejects with {@link GuestLockedError}
 * and every write it already made is put back. Inside an edit request (`editRequests`) it uses that request's
 * context, so the server still sees the request's refusals and commits; otherwise it starts one.
 */
export async function runGuestDirectEdit<T>(root: string, locks: readonly string[], edit: () => Promise<T>): Promise<T> {
  const outer = editRequests.getStore();
  const context: EditRequestContext = outer ?? newEditRequest();
  const from = context.commits.length;
  const previous = context.beforeCommit;
  // Set once a write was refused: whatever the edit then does with the refusal (rethrows its own error, or catches
  // it and carries on), its writes are put back and the guest gets the lock.
  let refused: GuestLockedError | undefined;
  context.beforeCommit = (commit) => {
    previous?.(commit);
    if (refused) throw refused;
    const lock = guestTouchedLocks(root, locks, commit)[0];
    if (lock !== undefined) throw (refused = new GuestLockedError(lock));
  };
  try {
    const result = await (outer ? edit() : editRequests.run(context, edit));
    if (refused) throw refused;
    return result;
  } catch (e) {
    if (refused) {
      undoCommits(context.commits.slice(from));
      throw refused;
    }
    throw e;
  } finally {
    context.beforeCommit = previous;
  }
}

/** Put back what `commits` wrote, last first (`commitSource` only overwrites a file that exists). Best effort: a file that can't be put back is left as the edit wrote it. */
function undoCommits(commits: readonly SourceCommit[]): void {
  for (const c of [...commits].reverse()) {
    try {
      writeFileSync(c.abs, c.before, "utf8");
    } catch {
      /* best effort */
    }
  }
}
