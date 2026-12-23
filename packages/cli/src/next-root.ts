import { existsSync } from "node:fs";
import path from "node:path";

/**
 * A design has no packages of its own: Node finds the project's by walking up. Next.js on Turbopack looks no higher than
 * the worktree's own folder, and answers every page with an error, unless it is told that the project is the root.
 *
 * shortcut: an app whose next.config sets `turbopack.root` itself keeps its own; read the config if one turns up.
 */
export function nextRootEnv(dir: string): Record<string, string> {
  const at = path.resolve(dir).split(path.sep);
  const i = at.findIndex((part, n) => part === ".inspa" && at[n + 1] === "worktrees");
  if (i < 0) return {};
  const project = at.slice(0, i).join(path.sep);
  // In a monorepo the packages can be at the repository's top, above the app.
  let top = project;
  while (!existsSync(path.join(top, ".git"))) {
    const up = path.dirname(top);
    if (up === top) return { NEXT_PRIVATE_OUTPUT_TRACE_ROOT: project };
    top = up;
  }
  return { NEXT_PRIVATE_OUTPUT_TRACE_ROOT: top };
}
