/**
 * Where drafts live (#393), the Settings choice from the master doc's drafts rules ("Teams that
 * don't want the folder in main pick a side branch (inspa/workspace) or this computer only"):
 *
 * - `project` (the default): `inspa/drafts/` is committed with the project, as `docs/drafts.md` says.
 * - `side-branch`: a team choice, kept in the committed `inspa/settings.json` (`{ "drafts": "side-branch" }`).
 *   Drafts are committed to `refs/heads/inspa/workspace` through plumbing on a temporary index
 *   ({@link syncDraftsToSideBranch}): the session branch, HEAD and the real index are never touched.
 *   `inspa/drafts/` is kept out of the session branch's steps through `.git/info/exclude`, and
 *   {@link restoreDraftsFromSideBranch} brings back drafts that are on the branch but not on disk.
 * - `local`: a per-machine choice, kept in git-ignored `.inspa/drafts-location.json`. `inspa/drafts/`
 *   is added to `.git/info/exclude` (never to the committed `.gitignore`), so drafts stay on disk,
 *   render and keep their intent.md, and never show in git status, session steps or hand-offs.
 *
 * The local choice wins on that machine. Switching never deletes, converts or loses a draft:
 * files on disk are left alone, leaving `side-branch` restores the branch's drafts first, and
 * leaving `local` / `side-branch` only removes inspa's own exclude line.
 *
 * Limits: `info/exclude` hides untracked files only, so drafts the session branch already tracks
 * stay tracked (nothing is `git rm --cached`, which would change the session branch). A sync adds
 * and updates files on `inspa/workspace`, and removes only the deleted files it is handed
 * (`removed`, from the CLI's drafts watcher, #431).
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { DESIGN_DIR, DRAFTS_PATH } from "./design-workspace.js";
import { ensureScratchDir, SCRATCH_DIR } from "./scratch.js";

export const DRAFT_LOCATIONS = ["project", "side-branch", "local"] as const;
export type DraftLocation = (typeof DRAFT_LOCATIONS)[number];

/** The plain labels for the Settings row, in the order shown. */
export const DRAFT_LOCATION_LABELS: Record<DraftLocation, string> = {
  project: "With the project",
  "side-branch": "On a side branch",
  local: "On this computer only",
};

/** The side branch's short name and full ref. */
export const DRAFTS_SIDE_BRANCH = "inspa/workspace";
export const DRAFTS_SIDE_REF = `refs/heads/${DRAFTS_SIDE_BRANCH}`;
/** The team's workspace settings, committed: `inspa/settings.json`. */
export const DESIGN_SETTINGS_FILE = "settings.json";
/** This machine's choice, git-ignored: `.inspa/drafts-location.json`. */
export const LOCAL_DRAFTS_LOCATION_FILE = "drafts-location.json";
/** The comment inspa writes above its line in `info/exclude`, so it only ever removes its own. */
export const DRAFTS_EXCLUDE_MARKER = "# inspa: drafts kept off the session branch (Settings › Where drafts live)";

export function isDraftLocation(v: unknown): v is DraftLocation {
  return typeof v === "string" && (DRAFT_LOCATIONS as readonly string[]).includes(v);
}

function readJson(file: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(readFileSync(file, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function teamFile(root: string): string {
  return path.join(path.resolve(root), DESIGN_DIR, DESIGN_SETTINGS_FILE);
}

function localFile(root: string): string {
  return path.join(path.resolve(root), SCRATCH_DIR, LOCAL_DRAFTS_LOCATION_FILE);
}

/** Where this project's drafts live on this machine. `project` unless a choice was saved. */
export function draftsLocation(root: string): DraftLocation {
  if (readJson(localFile(root))?.drafts === "local") return "local";
  return readJson(teamFile(root))?.drafts === "side-branch" ? "side-branch" : "project";
}

// ---- git ----------------------------------------------------------------

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return new Promise((done, fail) => {
    execFile("git", args, { cwd, env, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) =>
      err ? fail(new Error(`git ${args.join(" ")} failed: ${String(stderr).trim() || err.message}`)) : done(String(stdout)),
    );
  });
}

function gitBlob(cwd: string, sha: string): Promise<Buffer> {
  return new Promise((done, fail) => {
    execFile("git", ["cat-file", "blob", sha], { cwd, encoding: "buffer", maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (err, stdout) =>
      err ? fail(err) : done(stdout),
    );
  });
}

async function gitOk(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    return (await git(cwd, args)).trim();
  } catch {
    return undefined;
  }
}

/** The project's place in its repository, or undefined when `root` is not in a git work tree. */
async function repoOf(root: string): Promise<{ top: string; prefix: string } | undefined> {
  const abs = path.resolve(root);
  const top = await gitOk(abs, ["rev-parse", "--show-toplevel"]);
  if (!top) return undefined;
  const prefix = (await gitOk(abs, ["rev-parse", "--show-prefix"])) ?? "";
  return { top, prefix };
}

/** `inspa/drafts` as the repository names it (below a monorepo's top: `app/inspa/drafts`). */
function repoDraftsPath(prefix: string): string {
  return `${prefix}${DRAFTS_PATH}`;
}

// ---- info/exclude -------------------------------------------------------

async function excludeFile(root: string): Promise<string | undefined> {
  const abs = path.resolve(root);
  const p = await gitOk(abs, ["rev-parse", "--git-path", "info/exclude"]);
  return p ? path.resolve(abs, p) : undefined;
}

/** True when inspa's line keeping `inspa/drafts/` out of git is in `info/exclude`. */
export async function draftsExcluded(root: string): Promise<boolean> {
  const repo = await repoOf(root);
  const file = await excludeFile(root);
  if (!repo || !file || !existsSync(file)) return false;
  const pattern = `/${repoDraftsPath(repo.prefix)}/`;
  return readFileSync(file, "utf8").split(/\r?\n/).includes(pattern);
}

async function setDraftsExcluded(root: string, on: boolean): Promise<void> {
  const repo = await repoOf(root);
  const file = await excludeFile(root);
  if (!repo || !file) return;
  const pattern = `/${repoDraftsPath(repo.prefix)}/`;
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = text.split("\n");
  const has = lines.some((l) => l.replace(/\r$/, "") === pattern);
  if (on) {
    if (has) return;
    mkdirSync(path.dirname(file), { recursive: true });
    const sep = text === "" || text.endsWith("\n") ? "" : "\n";
    writeFileSync(file, `${text}${sep}${DRAFTS_EXCLUDE_MARKER}\n${pattern}\n`, "utf8");
    return;
  }
  if (!has) return;
  const kept = lines.filter((l, i) => {
    const bare = l.replace(/\r$/, "");
    if (bare === pattern) return false;
    // Our marker, when it sits right above our pattern.
    return !(bare === DRAFTS_EXCLUDE_MARKER && lines[i + 1]?.replace(/\r$/, "") === pattern);
  });
  writeFileSync(file, kept.join("\n"), "utf8");
}

// ---- the side branch ----------------------------------------------------

/** Author/committer for plumbing commits when git has no identity configured (a fresh machine, CI). */
async function identityEnv(cwd: string): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = {};
  if (!(await gitOk(cwd, ["config", "user.name"]))) {
    env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = "inspa";
  }
  if (!(await gitOk(cwd, ["config", "user.email"]))) {
    env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = "inspa@localhost";
  }
  return env;
}

export interface SideBranchSyncOptions {
  /**
   * Root-relative draft files (under `inspa/drafts/`) that were deleted on disk and should leave
   * `inspa/workspace` too. Only these are removed: a sync never drops a file it was not told about,
   * so a fresh clone that has not restored yet still never wipes the branch.
   */
  removed?: readonly string[];
}

export interface SideBranchSync {
  /** The new commit on `inspa/workspace`, or undefined when nothing changed (or there was nothing to sync). */
  commit?: string;
}

/**
 * Commit the drafts on disk to `refs/heads/inspa/workspace`, on a temporary index: never checks
 * the branch out, never moves HEAD, never touches the session branch or the real index. The
 * branch's other files are kept (the index starts from its tip), and a draft that is on the
 * branch but not on disk stays there (a fresh clone that has not restored yet never wipes it).
 * No commit when the tree is unchanged. A project outside git does nothing.
 */
export async function syncDraftsToSideBranch(
  root: string,
  message = "inspa: update drafts",
  opts: SideBranchSyncOptions = {},
): Promise<SideBranchSync> {
  const abs = path.resolve(root);
  const repo = await repoOf(abs);
  if (!repo) return {};
  // Deletions the caller saw: only files under inspa/drafts/ that are really gone from disk.
  const gone = (opts.removed ?? [])
    .map((f) => f.split(path.sep).join("/").replace(/^\.\//, ""))
    .filter((f) => f.startsWith(`${DRAFTS_PATH}/`) && !f.split("/").includes("..") && !existsSync(path.join(abs, f)));
  const env0: NodeJS.ProcessEnv = { ...process.env, ...(await identityEnv(abs)) };
  // Two syncs at once (the server's drafts watch and "make real", #431) race on the branch: the
  // compare-and-swap below fails for the slower one, which then rebuilds on the new tip.
  for (let attempt = 0; ; attempt++) {
    const parent = await gitOk(abs, ["rev-parse", "--verify", "--quiet", `${DRAFTS_SIDE_REF}^{commit}`]);
    if (!parent && !existsSync(path.join(abs, DRAFTS_PATH))) return {};
    const tmp = await mkdtemp(path.join(os.tmpdir(), "inspa-drafts-index-"));
    const env: NodeJS.ProcessEnv = { ...env0, GIT_INDEX_FILE: path.join(tmp, "index") };
    try {
      if (parent) await git(abs, ["read-tree", parent], env);
      if (existsSync(path.join(abs, DRAFTS_PATH))) {
        // -f: our own exclude line (and any .gitignore) would otherwise skip the drafts; --ignore-removal: additive only.
        await git(abs, ["add", "-f", "--ignore-removal", "--", DRAFTS_PATH], env);
      }
      if (parent && gone.length) await git(abs, ["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", ...gone], env);
      const tree = (await git(abs, ["write-tree"], env)).trim();
      if (parent && (await gitOk(abs, ["rev-parse", `${parent}^{tree}`])) === tree) return {};
      const commit = (await git(abs, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", message], env)).trim();
      // Compare-and-swap: a concurrent sync that moved the branch makes this fail instead of losing its commit.
      try {
        await git(abs, ["update-ref", "-m", message, DRAFTS_SIDE_REF, commit, parent ?? ""], env);
      } catch (e) {
        const now = await gitOk(abs, ["rev-parse", "--verify", "--quiet", `${DRAFTS_SIDE_REF}^{commit}`]);
        if (attempt < 4 && now !== parent) continue; // the branch moved under us: rebuild on its new tip
        throw e;
      }
      return { commit };
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
}

/**
 * Write back every draft file that is on `inspa/workspace` but missing on disk (on open, after a
 * clone or a switch away from the side branch). Existing files are never overwritten. Returns the
 * files written, root-relative. No branch, or no git: nothing.
 */
export async function restoreDraftsFromSideBranch(root: string): Promise<string[]> {
  const abs = path.resolve(root);
  const repo = await repoOf(abs);
  if (!repo) return [];
  const tip = await gitOk(abs, ["rev-parse", "--verify", "--quiet", `${DRAFTS_SIDE_REF}^{commit}`]);
  if (!tip) return [];
  const listing = await git(repo.top, ["ls-tree", "-r", "-z", "--full-name", tip, "--", repoDraftsPath(repo.prefix)]);
  const restored: string[] = [];
  for (const entry of listing.split("\0")) {
    const m = /^(\d+) blob ([0-9a-f]+)\t(.+)$/.exec(entry);
    if (!m) continue;
    const file = path.join(repo.top, m[3]!);
    if (existsSync(file)) continue;
    mkdirSync(path.dirname(file), { recursive: true });
    await writeFileAtomic(file, await gitBlob(repo.top, m[2]!), undefined, m[1] === "100755" ? 0o755 : undefined);
    restored.push(path.relative(abs, file).split(path.sep).join("/"));
  }
  return restored;
}

// ---- choosing ------------------------------------------------------------

/**
 * Make git match the saved choice: `local` and `side-branch` exclude `inspa/drafts/`, `project`
 * removes inspa's exclude line; `side-branch` also restores missing drafts from the branch.
 * Call it when a project opens. Returns the choice.
 */
export async function applyDraftsLocation(root: string): Promise<DraftLocation> {
  const where = draftsLocation(root);
  await setDraftsExcluded(root, where !== "project");
  if (where === "side-branch") await restoreDraftsFromSideBranch(root);
  return where;
}

async function writeTeamChoice(root: string, where: DraftLocation): Promise<void> {
  const file = teamFile(root);
  const current = readJson(file);
  if (where === "side-branch") {
    if (current?.drafts === "side-branch") return;
    mkdirSync(path.dirname(file), { recursive: true });
    await writeFileAtomic(file, `${JSON.stringify({ ...current, drafts: "side-branch" }, null, 2)}\n`);
    return;
  }
  // The default is never written: a file is only created for side-branch, and only our key is removed.
  if (!current || !("drafts" in current)) return;
  const { drafts: _drafts, ...rest } = current;
  await writeFileAtomic(file, `${JSON.stringify(rest, null, 2)}\n`);
}

/**
 * Save where drafts live and make git match. `local` is saved for this machine only
 * (`.inspa/drafts-location.json`) and touches no committed file. `side-branch` and `project` are
 * the team's choice (`inspa/settings.json`) and clear this machine's `local`. Switching to
 * `side-branch` commits the drafts there at once; switching away from it restores the branch's
 * drafts first. Nothing on disk is ever deleted.
 */
export async function setDraftsLocation(root: string, where: DraftLocation): Promise<DraftLocation> {
  if (!isDraftLocation(where)) throw new Error(`Not a drafts location: ${JSON.stringify(where)} (use ${DRAFT_LOCATIONS.join(", ")})`);
  const abs = path.resolve(root);
  const before = draftsLocation(abs);
  const team = readJson(teamFile(abs))?.drafts === "side-branch" ? "side-branch" : "project";
  // Leaving the side branch (for good, or for this machine): bring its drafts back to disk first.
  if ((before === "side-branch" || team === "side-branch") && where !== "side-branch") await restoreDraftsFromSideBranch(abs);
  if (where === "local") {
    await ensureScratchDir(abs);
    await writeFileAtomic(localFile(abs), `${JSON.stringify({ drafts: "local" }, null, 2)}\n`);
  } else {
    rmSync(localFile(abs), { force: true });
    await writeTeamChoice(abs, where);
  }
  await setDraftsExcluded(abs, where !== "project");
  if (where === "side-branch") await syncDraftsToSideBranch(abs, "inspa: keep drafts on the side branch");
  return draftsLocation(abs);
}
