/**
 * Working-tree snapshots, used to tell which files an agent changed.
 * `git status --porcelain` before vs after, plus a content hash of every dirty
 * file, so an edit to a file that was already dirty is still noticed.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** Where a directory sits in its git repository. */
export interface RepoPaths {
  /** Repo top level, as git reports it (`rev-parse --show-toplevel`). */
  top: string;
  /** The directory relative to `top`, forward slashes, "" or ending in "/" (`--show-prefix`). */
  prefix: string;
}

const repoPathsCache = new Map<string, Promise<RepoPaths>>();

/**
 * `top` and `prefix` of the repo holding `dir`, from one `git rev-parse` call, cached per
 * directory for the life of the process (#657): every snapshot, diff, session checkpoint and
 * variant run asked git again, and each spawn forks the whole Node process. A directory's place
 * in its repo doesn't change while Inspa runs. Failures (not a repo yet) aren't cached.
 */
export function repoPaths(dir: string): Promise<RepoPaths> {
  const key = resolve(dir);
  let hit = repoPathsCache.get(key);
  if (!hit) {
    hit = git(key, ["-c", "core.quotepath=off", "rev-parse", "--show-toplevel", "--show-prefix"]).then((out) => {
      const [top = "", prefix = ""] = out.replace(/\r/g, "").split("\n");
      return { top: top.trim(), prefix: prefix.trim() };
    });
    hit.catch(() => repoPathsCache.delete(key));
    repoPathsCache.set(key, hit);
  }
  return hit;
}

/** Map of root-relative path → "<status>:<content hash>" for every dirty file under root. */
export type TreeSnapshot = Map<string, string>;

async function hashFile(abs: string): Promise<string> {
  try {
    return createHash("sha1")
      .update(await readFile(abs))
      .digest("hex");
  } catch {
    return "missing";
  }
}

/**
 * Never part of an edit's files (#1455, #1715): installed packages and what dev servers and build tools keep writing
 * while a run is going (Vite's dep optimizer fills `node_modules/.vite/deps/**`; Next 16 appends to
 * `.next/dev/logs/next-development.log`). A project with no `.gitignore`, common on first open, otherwise lists every
 * one of them as untracked: the snapshot hashed each file on every turn, and a run held for approval could never land,
 * because a log it "changed" had moved again by the time Allow was clicked. Matched as a whole path segment at any
 * depth, so a monorepo's `apps/web/.next/` is left out too.
 */
export const GENERATED_DIRS: readonly string[] = ["node_modules", ".next", ".vite", "dist", ".turbo", ".svelte-kit", ".nuxt", ".parcel-cache"];

const GENERATED_PATHSPECS = GENERATED_DIRS.map((d) => `:(exclude,glob)**/${d}/**`);

/** Whether a root-relative path is in (or is) one of {@link GENERATED_DIRS}, at any depth. */
export function isGeneratedOutput(rel: string): boolean {
  return rel.split("/").some((seg) => GENERATED_DIRS.includes(seg));
}

/** Snapshot the dirty (modified, added, deleted, untracked) files under `root`, minus installed packages and dev-server output ({@link GENERATED_DIRS}). */
export async function snapshotTree(root: string): Promise<TreeSnapshot> {
  // Porcelain paths are relative to the repo top level. Strip root's prefix within the
  // repo rather than comparing absolute paths: on Windows, os.tmpdir() can be an 8.3
  // short path (RUNNER~1) while git reports the long one, so path.relative() breaks.
  const { prefix } = await repoPaths(root);
  const out = await git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ".", ...GENERATED_PATHSPECS]);
  const entries = out.split("\0");
  const snap: TreeSnapshot = new Map();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const path = entry.slice(3);
    // Renames/copies are followed by the original path as a separate entry.
    if (status[0] === "R" || status[0] === "C") i++;
    if (!path.startsWith(prefix)) continue;
    const rel = path.slice(prefix.length);
    // The pathspecs keep git from listing them; this also drops a symlinked `node_modules`, which
    // git lists as one bare entry the glob doesn't match.
    if (isGeneratedOutput(rel)) continue;
    snap.set(rel, `${status}:${await hashFile(join(root, rel))}`);
  }
  // Drafts (prototype screens and component proposals, #28) live in the committed `inspa/drafts/`,
  // so git status lists them like any other file: no hand listing needed.
  return snap;
}

/** Files whose status or content differs between two snapshots, sorted. */
export function diffSnapshots(before: TreeSnapshot, after: TreeSnapshot): string[] {
  const changed = new Set<string>();
  for (const [path, sig] of after) if (before.get(path) !== sig) changed.add(path);
  for (const path of before.keys()) if (!after.has(path)) changed.add(path);
  return [...changed].sort();
}
