/**
 * The copy of an app that a link is built from, so that the person's own files and config are never touched. It sits in
 * the project's `.inspa` folder, below the packages it needs: Node finds them by walking up, and Next.js on Turbopack
 * refuses a linked `node_modules`. A design's worktree has none of its own either, and finds the project's.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SCRATCH_DIR, SCRATCH_GITIGNORE } from "../scratch.js";

/** The nearest folder from `dir` up that `has` holds for, or undefined. */
function above(dir: string, has: (d: string) => boolean): string | undefined {
  for (let at = dir; ; at = path.dirname(at)) {
    if (has(at)) return at;
    if (at === path.dirname(at)) return undefined;
  }
}

const packagesOf = (root: string) => above(root, (d) => existsSync(path.join(d, "node_modules"))) ?? root;

/** The top of the repository around the packages: in a monorepo they can link to anywhere in it. */
export function packagesRoot(root: string): string {
  const home = packagesOf(path.resolve(root));
  // A design's worktree is in the project, and ends the search too early: its `.git` is a file.
  return above(home, (d) => existsSync(path.join(d, ".git")) && !d.includes(`${path.sep}${SCRATCH_DIR}${path.sep}`)) ?? home;
}

/** Copies the app at `root`, without its packages and what `skip` names at its top. The caller removes the copy. */
export function stageProject(root: string, skip: ReadonlySet<string>): string {
  const abs = path.resolve(root);
  const scratch = path.join(packagesOf(abs), SCRATCH_DIR);
  mkdirSync(path.join(scratch, "share"), { recursive: true });
  if (!existsSync(path.join(scratch, ".gitignore"))) writeFileSync(path.join(scratch, ".gitignore"), SCRATCH_GITIGNORE);
  const stage = mkdtempSync(path.join(scratch, "share", "build-"));
  try {
    // One by one: Node copies no folder into itself, whatever is left out.
    for (const name of readdirSync(abs)) {
      if (name === "node_modules" || name === ".git" || name === SCRATCH_DIR || skip.has(name)) continue;
      cpSync(path.join(abs, name), path.join(stage, name), { recursive: true });
    }
    // Tailwind reads the .gitignore files up to the repository's top, and `.inspa` ignores all of itself: this is a top.
    mkdirSync(path.join(stage, ".git"));
    return stage;
  } catch (e) {
    rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}
