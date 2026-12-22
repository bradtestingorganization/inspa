/** Removing a git worktree Inspa made: the one place that does it, so no caller can delete through a link. */
import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";

const git = (cwd: string, args: string[]) => new Promise<boolean>((done) => execFile("git", args, { cwd, windowsHide: true }, (err) => done(!err)));

/**
 * Delete the worktree folder, then git's registration of it. Never `git worktree remove` on a folder that is there: on
 * Windows it follows a junction, so a linked `node_modules` would empty the user's real one. Node's `rm` removes the link.
 * Rejects when a file in it is still in use; the worktree is then still registered.
 */
export async function removeWorktree(repo: string, worktree: string): Promise<void> {
  await rm(worktree, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (!(await git(repo, ["worktree", "remove", "--force", worktree]))) await git(repo, ["worktree", "prune"]);
}
