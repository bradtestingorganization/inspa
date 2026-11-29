/**
 * Rebuild a set of options from git alone (#1082), for callers that only know an option's
 * branch name (the MCP `pick_option` tool runs in another process than the board, so it has
 * no in-memory `Variant`s). `continueWithVariant` needs the option's base commit, its letter and
 * every sibling's branch + worktree; all of that is recoverable from the branch names
 * `inspa/<slug>-<letter>`, the option commit's message (`… (Inspa option B)`) and
 * `git worktree list`.
 */
import { execFile } from "node:child_process";
import path from "node:path";
import { MAX_DIFF_FILE_BYTES } from "./edit/diff.js";
import { classifyChanges, type BehaviourChange, type FileChange } from "./guardrails/visual-only.js";
import { SCRATCH_DIR } from "./scratch.js";
import { VariantError, type Variant } from "./variants.js";

/** An option branch: `inspa/<slug>-<letter>`. */
export const OPTION_BRANCH_RE = /^inspa\/([a-z0-9][a-z0-9-]*)-([a-z])$/;

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    execFile("git", args, { cwd, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) =>
      err ? fail(new VariantError(`git ${args.join(" ")} failed: ${String(stderr).trim() || err.message}`)) : done(String(stdout).trim()),
    );
  });
}

export interface VariantSet {
  /** The option the branch names. */
  variant: Variant;
  /** Every option of its set that still has a branch (including `variant`), in letter order. */
  variants: Variant[];
}

/** Branch → worktree path, from `git worktree list --porcelain`. */
async function worktreesByBranch(root: string): Promise<Map<string, string>> {
  const out = await git(root, ["worktree", "list", "--porcelain"]);
  const map = new Map<string, string>();
  let wt: string | undefined;
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) wt = line.slice("worktree ".length);
    else if (line.startsWith("branch refs/heads/") && wt) map.set(line.slice("branch refs/heads/".length), wt);
  }
  return map;
}

async function describeBranch(root: string, top: string, branch: string, worktree: string): Promise<Variant> {
  const m = OPTION_BRANCH_RE.exec(branch)!;
  const letter = m[2]!;
  const tip = await git(root, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]);
  const subject = await git(root, ["log", "-1", "--format=%s", tip]);
  // The agent's change is one commit "… (Inspa option X)" on top of the base; no such commit
  // means the agent changed nothing, so the base is the tip itself.
  const made = subject.endsWith(`(Inspa option ${letter.toUpperCase()})`);
  const baseCommit = made ? await git(root, ["rev-parse", `${tip}^`]) : tip;
  const names = await git(root, ["diff", "--name-only", "--no-renames", "--relative", baseCommit, tip, "--", "."]);
  const appDir = path.join(worktree, path.relative(top, root));
  const changedFiles = names ? names.split("\n") : [];
  // Visual only (#239): flagged like an option the board made, so a pick of it is held and its step flagged.
  const behaviourChange = await branchBehaviour(root, baseCommit, tip, changedFiles).catch(() => undefined);
  return {
    id: `${m[1]}-${letter}`,
    letter,
    branch,
    url: "",
    worktree,
    appDir,
    baseRef: baseCommit,
    baseCommit,
    changedFiles,
    summary: made ? subject.replace(/\s*\(Inspa option [A-Z]\)$/, "") : "",
    outsideScope: [],
    diffs: [],
    ...(behaviourChange ? { behaviourChange } : {}),
  };
}

/** A file (root-relative) at `rev`: its text, null when it is not there, `too-big` past the diff limit. */
async function blobAt(root: string, rev: string, file: string): Promise<string | null | "too-big"> {
  const spec = `${rev}:./${file}`;
  const size = await git(root, ["cat-file", "-s", spec]).catch(() => undefined);
  if (size === undefined) return null;
  if (Number(size) > MAX_DIFF_FILE_BYTES) return "too-big";
  return git(root, ["cat-file", "blob", spec]).then(
    (t) => t,
    () => null,
  );
}

/** The option's change from `base` to `tip`, read by the Visual only check; undefined when it is visual. */
async function branchBehaviour(root: string, base: string, tip: string, files: string[]): Promise<BehaviourChange | undefined> {
  const changes: FileChange[] = [];
  for (const file of files) {
    const before = await blobAt(root, base, file);
    const after = await blobAt(root, tip, file);
    changes.push(before === "too-big" || after === "too-big" ? { file, before: null, after: null, unread: true } : { file, before, after });
  }
  const verdict = classifyChanges(changes);
  return verdict.kind === "behaviour" ? { reasons: verdict.reasons } : undefined;
}

/**
 * The option on `branch` and its whole set (sibling branches `inspa/<slug>-<letter>`).
 * Throws `VariantError` when `branch` isn't an option branch or isn't a local branch.
 */
export async function variantSetFromBranch(root: string, branch: string): Promise<VariantSet> {
  const abs = path.resolve(root);
  const m = OPTION_BRANCH_RE.exec(branch);
  if (!m) throw new VariantError(`"${branch}" isn't an Inspa option branch (inspa/<slug>-<letter>).`);
  const local = (await git(abs, ["for-each-ref", "--format=%(refname:short)", `refs/heads/inspa/${m[1]}-*`])).split("\n").filter(Boolean);
  if (!local.includes(branch)) throw new VariantError(`No local branch "${branch}".`);
  const siblings = local.filter((b) => OPTION_BRANCH_RE.exec(b)?.[1] === m[1]).sort();
  const top = await git(abs, ["rev-parse", "--show-toplevel"]);
  const trees = await worktreesByBranch(abs);
  const variants = await Promise.all(
    siblings.map((b) =>
      describeBranch(abs, top, b, trees.get(b) ?? path.join(abs, SCRATCH_DIR, "worktrees", `${OPTION_BRANCH_RE.exec(b)![1]}-${OPTION_BRANCH_RE.exec(b)![2]}`)),
    ),
  );
  return { variant: variants.find((v) => v.branch === branch)!, variants };
}
