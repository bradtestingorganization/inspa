/**
 * Designs: sessions that do not touch each other or the user's folder. Each is a git worktree at
 * `<root>/.inspa/worktrees/designs/<slug>`, detached at the commit it started from, with its session inside it (`.inspa/sessions`)
 * and its current step on the branch `inspa/<slug>` (session.ts `DesignInfo`). There is no list on the side: the
 * worktrees are the list, so a restart finds what is there.
 *
 * Dependencies are not installed or linked: the worktree is inside the project, so Node finds the project's own
 * `node_modules` by walking up. HEAD stays detached so that the session's base is always HEAD, as it is in a plain session.
 */
import type { PrototypeDoc } from "@inspa/protocol";
import { partsOf, readPrototypeDoc } from "../draft-prototype.js";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { configuredBaseBranch } from "../compare-base.js";
import { DRAFTS_PATH } from "../design-workspace.js";
import type { FileDiff } from "../edit/diff.js";
import { repoPaths } from "../edit/git.js";
import { slugify } from "../naming.js";
import { discoverRoutes } from "../routes.js";
import { screenDraftSlugs } from "../prototypes.js";
import { ensureScratchDir, SCRATCH_DIR } from "../scratch.js";
import { screenScope } from "../screen-scope.js";
import { removeWorktree } from "../worktree.js";
import { copyDesign, createSession, listSessions, rebaseDesign, stepDiff, type DesignInfo, type Session } from "./session.js";
import { routePath, sessionScreens } from "./status.js";
import { revertedBy } from "./turns.js";

export class DesignError extends Error {
  override name = "DesignError";
  constructor(
    readonly reason: "no-git" | "no-commits" | "no-design" | "no-base" | "failed",
    message: string,
  ) {
    super(message);
  }
}

function git(cwd: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((done) =>
    // No optional locks: `git status` would otherwise rewrite the user's index to refresh it.
    execFile("git", ["--no-optional-locks", ...args], { cwd, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (e, out, err) =>
      done({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, out: String(out), err: String(err).trim() || (e?.message ?? "") }),
    ),
  );
}

async function must(cwd: string, args: string[]): Promise<string> {
  const r = await git(cwd, args);
  if (r.code !== 0) throw new DesignError("failed", `git ${args.find((a) => /^[a-z]/.test(a) && !a.includes("="))} failed: ${r.err}`);
  return r.out.trim();
}

const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
const designsDir = (root: string) => path.join(path.resolve(root), SCRATCH_DIR, "worktrees", "designs");

/** Why this project can't have designs, or undefined when it can. */
export async function designsUnavailable(root: string): Promise<DesignError | undefined> {
  const repo = await repoPaths(root).catch(() => undefined);
  if (!repo) return new DesignError("no-git", "Designs need git, and this project is not in a git repository. Your edits go straight to its files.");
  if ((await git(root, ["cat-file", "-e", `HEAD:${repo.prefix.replace(/\/$/, "")}`])).code !== 0)
    return new DesignError("no-commits", "Designs start from your last commit, and this project has none yet. Commit it first.");
  return undefined;
}

/** What the original app is on: the branch checked out in the user's folder (else the configured base branch) and its last commit. */
export async function originalApp(root: string): Promise<{ baseRef: string; commit: string }> {
  const [commit, branch] = await Promise.all([must(root, ["rev-parse", "HEAD"]), git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])]);
  return { commit, baseRef: branch.out.trim() || (await configuredBaseBranch(root)) || "main" };
}

/** The branch a new design's pull request goes into. */
export const branchBase = async (root: string): Promise<string> => (await configuredBaseBranch(root)) ?? (await originalApp(root)).baseRef;

/** Files in the user's folder with work no design has, because it is not committed: `git status` paths, relative to the root. */
export async function uncommittedWork(root: string): Promise<string[]> {
  const { prefix } = await repoPaths(root);
  const r = await git(root, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", "."]);
  return r.out
    .split("\0")
    .filter(Boolean)
    .map((f) => f.slice(3))
    .map((f) => (f.startsWith(prefix) ? f.slice(prefix.length) : f));
}

/** The designs of the project at `root`, oldest first. */
export async function listDesigns(root: string): Promise<Session[]> {
  const repo = await repoPaths(root).catch(() => undefined);
  if (!repo) return [];
  const find = async (slug: string) => {
    const worktree = path.join(designsDir(root), slug);
    const load = async () => (await listSessions(path.join(worktree, repo.prefix))).find((s) => s.design?.slug === slug);
    const found = await load();
    if (found || !existsSync(path.join(worktree, ".git"))) return found;
    // The project's folder was moved: git kept the old paths.
    await git(root, ["worktree", "repair", worktree]);
    return load();
  };
  const slugs = await readdir(designsDir(root)).catch(() => []);
  return (await Promise.all(slugs.map(find))).filter((s) => s !== undefined).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The git worktree of a design. */
export function designWorktree(root: string, design: Session): string {
  return path.join(designsDir(root), design.design!.slug);
}

/** `from`: the design to copy, with its changes; none: the original app, at the last commit. */
export async function createDesign(root: string, opts: { name: string; from?: Session; pages?: string[] }): Promise<Session> {
  const unavailable = await designsUnavailable(root);
  if (unavailable) throw unavailable;
  const name = opts.name.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) throw new DesignError("failed", "Give the design a name.");
  const { prefix } = await repoPaths(root);
  const [{ commit }, baseRef] = await Promise.all([originalApp(root), branchBase(root)]);
  const taken = lines(await must(root, ["for-each-ref", "--format=%(refname)", "refs/heads/inspa", "refs/remotes"])).map((r) => r.toLowerCase());
  const base = slugify(name);
  let slug = base;
  for (let n = 2; existsSync(path.join(designsDir(root), slug)) || taken.some((r) => r.endsWith(`/inspa/${slug}`)); n++) slug = `${base}-${n}`;

  await ensureScratchDir(root);
  await mkdir(designsDir(root), { recursive: true });
  const worktree = path.join(designsDir(root), slug);
  const design: DesignInfo = {
    slug,
    branch: `inspa/${slug}`,
    baseRef: opts.from?.design?.baseRef ?? baseRef,
    ...(opts.pages?.length ? { pages: opts.pages } : opts.from?.design?.pages ? { pages: opts.from.design.pages } : {}),
  };
  try {
    // The user's hooks (an install after a checkout, say) are for their own folder.
    const quiet = ["-c", "core.hooksPath=/dev/null", "-c", "core.longpaths=true"];
    await must(root, [...quiet, "worktree", "add", "--quiet", "--detach", worktree, opts.from?.base ?? commit]);
    const appDir = path.join(worktree, prefix);
    await prepareDesign(root, appDir, worktree);
    await copyFile(path.join(opts.from?.root ?? root, SCRATCH_DIR, "workspace.json"), path.join(appDir, SCRATCH_DIR, "workspace.json")).catch(() => undefined);
    return opts.from ? await copyDesign(opts.from, appDir, { name, design }) : await createSession(appDir, { name, design });
  } catch (e) {
    await removeWorktree(root, worktree).catch(() => undefined);
    await git(root, ["branch", "-D", design.branch]);
    throw e;
  }
}

/** The project's Inspa settings a design follows; they are saved in the user's folder. */
const SETTINGS = ["settings.json", "controls.json", "drafts-location.json"];

/** Give a design what git does not carry: Inspa's settings and the app's git-ignored `.env` files, as they are now. Before each start. */
export async function prepareDesign(root: string, appDir: string, worktree: string): Promise<void> {
  const scratch = await ensureScratchDir(appDir);
  for (const f of SETTINGS) await copyFile(path.join(root, SCRATCH_DIR, f), path.join(scratch, f)).catch(() => undefined);
  if (existsSync(path.join(appDir, "package.json")) && !existsSync(path.join(appDir, "node_modules"))) {
    // The dev server's cache goes here. It ignores itself: the user's own ignore rules may not, and are not ours to change.
    await mkdir(path.join(appDir, "node_modules"));
    await writeFile(path.join(appDir, "node_modules", ".gitignore"), "*\n");
  }
  const { top } = await repoPaths(root);
  for (const [from, to] of new Map([
    [path.resolve(root), appDir],
    [path.resolve(top), worktree],
  ])) {
    const env = (await readdir(from).catch(() => [])).filter((f) => /^\.env(\.|$)/.test(f));
    // Only what git ignores: anything else would become part of the design's steps, and its pull request.
    if (env.length) for (const f of lines((await git(to, ["check-ignore", "--", ...env])).out)) await copyFile(path.join(from, f), path.join(to, f));
  }
}

/** Remove a design: its worktree, its branch, its private refs. Its dev server must be stopped. Its pull request is not touched. */
export async function removeDesign(root: string, s: Session): Promise<void> {
  const worktree = designWorktree(root, s);
  const left = await removeWorktree(root, worktree).then(
    () => undefined,
    (e: unknown) => e as Error,
  );
  const refs = lines((await git(root, ["for-each-ref", "--format=%(refname)", "refs/inspa"])).out);
  for (const ref of refs) if (ref.includes(s.id)) await git(root, ["update-ref", "-d", ref]);
  await git(root, ["branch", "-D", s.design!.branch]);
  if (left)
    throw new DesignError("failed", `The design is deleted, but another program still uses its folder, so delete ${worktree} yourself: ${left.message}`);
}

/** The pages a design is about: the ones picked for it and the ones its steps were made on. */
const pagesOf = (s: Session) => [...new Set([...(s.design?.pages ?? []), ...sessionScreens(s)])];

/** Prototypes in the design that its base does not have. */
export async function newPrototypes(s: Session): Promise<string[]> {
  const slugs = screenDraftSlugs(s.root);
  if (!slugs.length) return [];
  const had = new Set(lines((await git(s.root, ["ls-tree", "--name-only", `${s.base}:./${DRAFTS_PATH}`])).out));
  // A screen of another prototype is one of its steps.
  const parts = partsOf(new Map(slugs.flatMap((d) => [[d, readPrototypeDoc(s.root, d)] as const]).filter((x): x is readonly [string, PrototypeDoc] => !!x[1])));
  return slugs.filter((d) => !had.has(d) && !parts.has(d));
}

export interface DesignUpdates {
  baseRef: string;
  /** Commits on the base branch that the design does not have. */
  commits: number;
  /** The design's pages whose files those commits changed. */
  pages: string[];
  /** Files both the commits and the design changed, relative to the app. */
  files: string[];
}

/** The tip of the user's branch the design started from. */
async function baseTip(s: Session): Promise<string> {
  const { baseRef } = s.design!;
  const r = await git(s.root, ["rev-parse", "--verify", "--quiet", `refs/heads/${baseRef}^{commit}`]);
  if (r.code !== 0) throw new DesignError("no-base", `The branch ${baseRef}, which this design started from, is no longer there.`);
  return r.out.trim();
}

/** What is new on the design's base branch, and whether it touches the design's pages. */
export async function designUpdates(s: Session): Promise<DesignUpdates> {
  const tip = await baseTip(s);
  const { baseRef } = s.design!;
  const commits = Number(await must(s.root, ["rev-list", "--count", `${s.base}..${tip}`]));
  if (!commits) return { baseRef, commits, pages: [], files: [] };
  const changed = async (to: string) => new Set(lines(await must(s.root, ["-c", "core.quotepath=off", "diff", "--name-only", "--relative", s.base, to])));
  const [theirs, ours] = await Promise.all([changed(tip), changed(s.checkpoints[s.cur]!.sha)]);
  const routes = discoverRoutes(s.root);
  const touched = (route: string) => {
    const scope = screenScope(s.root, { route }, routes);
    return !!scope && [scope.page.file, ...scope.own, ...scope.shared.map((f) => f.file)].some((f) => theirs.has(f));
  };
  return { baseRef, commits, pages: pagesOf(s).filter(touched), files: [...ours].filter((f) => theirs.has(f)) };
}

/** Bring the base branch's new commits into the design ({@link rebaseDesign}): the files that changed. A conflict changes nothing. */
export async function updateDesign(s: Session): Promise<string[]> {
  const tip = await baseTip(s);
  const isOlder = (await git(s.root, ["merge-base", "--is-ancestor", tip, s.base])).code === 0;
  return isOlder ? [] : rebaseDesign(s, tip);
}

/** One side's changes to one thing. */
export interface DesignSide {
  steps: number[];
  /** The latest of those steps, in its own words. */
  text: string;
  /** What each of those steps changed. */
  diffs: FileDiff[];
}

/** A thing the two designs do not share; a side left out is as it was. */
export interface DesignDifference {
  what: string;
  src?: string;
  a?: DesignSide;
  b?: DesignSide;
}

export interface DesignComparison {
  /** `page` is null for changes made on no page (a token, say). */
  pages: { page: string | null; differences: DesignDifference[] }[];
}

/** What two designs changed differently, per page. A side left out is the original app. Steps a copy shares with its source are not listed. */
export async function compareDesigns(a: Session | undefined, b: Session | undefined): Promise<DesignComparison> {
  // A step's time survives a copy and an update from the base branch; its commit does not.
  const live = (s: Session | undefined) => {
    if (!s) return [];
    const undone = revertedBy(s);
    return s.checkpoints.flatMap((c, n) => (n >= 1 && n <= s.cur && !undone.has(n) && c.kind !== "revert" && c.kind !== "pick" ? [{ s, c, n }] : []));
  };
  const [ofA, ofB] = [live(a), live(b)];
  const both = new Set(ofA.map((x) => x.c.at).filter((at) => ofB.some((y) => y.c.at === at)));
  const pages = new Map<string | null, Map<string, DesignDifference>>();
  for (const [side, steps] of [
    ["a", ofA],
    ["b", ofB],
  ] as const) {
    for (const { s, c, n } of steps) {
      if (both.has(c.at)) continue;
      const text = (c.summary ?? c.prompt ?? c.kind).replace(/\s+/g, " ").trim();
      const file = c.src?.replace(/(:\d+){1,2}$/, "");
      const page = routePath(c.route) ?? null;
      const rows = pages.get(page) ?? new Map<string, DesignDifference>();
      pages.set(page, rows);
      // The same component of the same file is the same thing; line numbers differ between the two.
      const key = c.component || file ? `${c.component ?? ""}|${file ?? ""}` : `${side}${n}`;
      const row = rows.get(key) ?? { what: c.component ?? file ?? text, ...(c.src ? { src: c.src } : {}) };
      rows.set(key, row);
      const had = row[side];
      row[side] = { steps: [...(had?.steps ?? []), n], text, diffs: [...(had?.diffs ?? []), ...(await stepDiff(s, n))] };
    }
  }
  return { pages: [...pages].map(([page, rows]) => ({ page, differences: [...rows.values()] })) };
}
