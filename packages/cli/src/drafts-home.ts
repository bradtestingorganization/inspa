/**
 * Drafts on this computer (#1182; Terms › Draft): folders of their own under the projects folder (`~/Inspa/<name>`,
 * `projectsRoot()`) with no repo behind them: no git, or local git with no remote. Each keeps its own context
 * (context-store.ts `draftContextDir`), and may have a name other than its folder's in `inspa/draft.json`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/** The name a draft was given (#1258), or undefined when it has none (the editor shows the project's name). */
export function draftHomeName(dir: string | undefined): string | undefined {
  if (!dir) return undefined;
  try {
    const name = (JSON.parse(readFileSync(path.join(dir, "inspa", "draft.json"), "utf8")) as { name?: unknown } | null)?.name;
    return typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : undefined;
  } catch {
    return undefined;
  }
}

/** True when `dir` has git with at least one remote, so it is a repo project, not a draft. */
function hasRemote(dir: string): boolean {
  if (!existsSync(path.join(dir, ".git"))) return false;
  try {
    return execFileSync("git", ["remote"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim() !== "";
  } catch {
    // Git that can't answer is no repo we can push to: still a draft.
    return false;
  }
}

/** Whether `id` is a draft under `root`: one folder directly in it, never a path out of it. */
export function isDraft(id: string, root: string): boolean {
  if (!id || path.basename(id) !== id || id.startsWith(".")) return false;
  const dir = path.join(root, id);
  return !!statSync(dir, { throwIfNoEntry: false })?.isDirectory() && !hasRemote(dir);
}
