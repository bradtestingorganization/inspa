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
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { saidWords } from "@inspa/protocol";
import { configuredBaseBranch } from "../compare-base.js";
import { copyDesignContext, designContextDir } from "../context-files.js";
import { DRAFTS_PATH } from "../design-workspace.js";
import { repoPaths } from "../edit/git.js";
import { slugify } from "../naming.js";
import { discoverRoutes } from "../routes.js";
import { screenDraftSlugs } from "../prototypes.js";
import { ensureScratchDir, SCRATCH_DIR } from "../scratch.js";
import { designContents } from "./contents.js";
import { screenScope } from "../screen-scope.js";
import { removeWorktree } from "../worktree.js";
import {
  applyStep,
  copyDesign,
  createSession,
  fileAtCheckpoint,
  keptPicture,
  listSessions,
  rebaseDesign,
  stepPatch,
  useSpare,
  type Checkpoint,
  type DesignInfo,
  type Session,
} from "./session.js";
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

/**
 * A project Inspa started ("Start <name> with Inspa" is its first commit) that is only on this computer. There is no
 * finished app in it to protect: what is made goes into the project itself, and a design is only made when it is asked
 * for. Once it has a remote it is like any other app.
 */
export async function startedHere(root: string): Promise<boolean> {
  const [first, remotes] = await Promise.all([git(root, ["log", "--max-parents=0", "--format=%s", "HEAD"]), git(root, ["remote"])]);
  return first.code === 0 && remotes.code === 0 && !remotes.out.trim() && /^Start .+ with Inspa$/.test(first.out.trim());
}

/** Commit what a project Inspa started has now, so a design made from it has all of it. */
async function commitWork(root: string, name: string): Promise<void> {
  if (!(await uncommittedWork(root)).length) return;
  await must(root, ["add", "-A", "--", "."]);
  const named = (await git(root, ["config", "user.email"])).out.trim();
  const who = named ? [] : ["-c", "user.name=inspa", "-c", "user.email=inspa@localhost"];
  await must(root, [...who, "commit", "-q", "--no-verify", "--no-gpg-sign", "-m", `Save the project before ${name}`, "--", "."]);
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
export const listDesigns = async (root: string): Promise<Session[]> => (await everyDesign(root)).filter((s) => !s.design!.spare);

/** Designs made ahead that no change went into ({@link DesignInfo.spare}). */
export const spareDesigns = async (root: string): Promise<Session[]> => (await everyDesign(root)).filter((s) => s.design!.spare);

async function everyDesign(root: string): Promise<Session[]> {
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

/**
 * The project's library ({@link DesignInfo.library}); none until something in it was changed, and none again once all of
 * that is in the original app: that design is then a design like any other, and the next change starts a new library.
 */
export async function libraryDesign(root: string): Promise<Session | undefined> {
  for (const s of (await everyDesign(root)).reverse()) if (s.design!.library && !(await isCommitted(root, s))) return s;
  return undefined;
}

/** Everything the design changed is in the original app's last commit (its pull request was merged, say). */
async function isCommitted(root: string, s: Session): Promise<boolean> {
  const { files, tree } = await designContents(s);
  if (!files.length) return false;
  const { top, prefix } = await repoPaths(root);
  return (await git(top, ["--literal-pathspecs", "diff", "--quiet", "HEAD", tree, "--", ...files.map((f) => prefix + f.file)])).code === 0;
}

/** The git worktree of a design. */
export function designWorktree(root: string, design: Session): string {
  return path.join(designsDir(root), design.design!.slug);
}

/** `from`: the design to copy, with its changes; none: the original app, at the last commit. `spare`: made ahead ({@link DesignInfo.spare}). */
export async function createDesign(
  root: string,
  opts: { name: string; from?: Session; pages?: string[]; spare?: boolean; library?: boolean },
): Promise<Session> {
  const unavailable = await designsUnavailable(root);
  if (unavailable) throw unavailable;
  const name = opts.name.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) throw new DesignError("failed", "Give the design a name.");
  if (!opts.from && (await startedHere(root))) await commitWork(root, name);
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
    ...(opts.spare ? { spare: true as const } : {}),
    ...(opts.library ? { library: true as const } : {}),
    ...(opts.pages?.length ? { pages: opts.pages } : opts.from?.design?.pages ? { pages: opts.from.design.pages } : {}),
  };
  try {
    // The user's hooks (an install after a checkout, say) are for their own folder.
    const quiet = ["-c", "core.hooksPath=/dev/null", "-c", "core.longpaths=true"];
    await must(root, [...quiet, "worktree", "add", "--quiet", "--detach", worktree, opts.from?.base ?? commit]);
    const appDir = path.join(worktree, prefix);
    await prepareDesign(root, appDir, worktree);
    await copyLayout(opts.from?.root ?? root, appDir);
    if (!opts.from) return await createSession(appDir, { name, design });
    const copy = await copyDesign(opts.from, appDir, { name, design });
    await copyDesignContext(root, opts.from.id, copy.id);
    return copy;
  } catch (e) {
    await removeWorktree(root, worktree).catch(() => undefined);
    await git(root, ["branch", "-D", design.branch]);
    throw e;
  }
}

const copyLayout = (from: string, to: string) =>
  copyFile(path.join(from, SCRATCH_DIR, "workspace.json"), path.join(to, SCRATCH_DIR, "workspace.json")).catch(() => undefined);

/**
 * Give the spare design to the first change, as if it was made now: the canvas, Inspa's settings and the `.env` files
 * are the ones of this moment. False: the original app has moved on since, so the change needs a new design.
 */
export async function takeSpare(root: string, spare: Session, name: string): Promise<boolean> {
  const [{ commit }, baseRef] = await Promise.all([originalApp(root), branchBase(root)]);
  if (commit !== spare.base || baseRef !== spare.design!.baseRef) return false;
  await prepareDesign(root, spare.root, designWorktree(root, spare));
  await copyLayout(root, spare.root);
  await useSpare(spare, name);
  return true;
}

/** Copy a file that differs: a dev server starts again when its `.env` is written, the same or not. */
async function copyChanged(from: string, to: string): Promise<void> {
  const [now, was] = await Promise.all([readFile(from), readFile(to).catch(() => undefined)]);
  if (!was?.equals(now)) await copyFile(from, to);
}

/** The project's Inspa settings a design follows; they are saved in the user's folder. */
const SETTINGS = ["settings.json", "controls.json", "drafts-location.json"];

/** Give a design what git does not carry: Inspa's settings and the app's git-ignored `.env` files, as they are now. Before each start. */
export async function prepareDesign(root: string, appDir: string, worktree: string): Promise<void> {
  const scratch = await ensureScratchDir(appDir);
  for (const f of SETTINGS) await copyChanged(path.join(root, SCRATCH_DIR, f), path.join(scratch, f)).catch(() => undefined);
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
    if (env.length) for (const f of lines((await git(to, ["check-ignore", "--", ...env])).out)) await copyChanged(path.join(from, f), path.join(to, f));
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
  await rm(designContextDir(root, s.id), { recursive: true, force: true });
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
  /** What those steps did, in words. */
  text: string;
}

/** A thing the two designs do not share; a side left out is as it was. */
export interface DesignDifference {
  /** A tag ("h1"), a component ("StatusPill"), or words. */
  what: string;
  src?: string;
  a?: DesignSide;
  b?: DesignSide;
}

export interface DesignComparison {
  /** `page` is null for changes made on no page (a token, say). */
  pages: { page: string | null; differences: DesignDifference[] }[];
}

const oneLine = (s: string, max = 80) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};
const EDIT = /^(.+?) · (.+?)(?: · (.*) → (.*))?$/s;
/** ".card padding: 4px → 8px (Card.css)", as a style write with no title is summed up. */
const CSS_EDIT = /^\S+ ([a-z-]+): (?:[^;]+? → )?([^;]+?) \([^()]+\)$/;

/** A step in words: the thing it changed when the step names it, which part of it, and what it is now. */
function inWords(c: Checkpoint): { what?: string; label: string; now: string } {
  const title = c.prompt ?? c.summary ?? c.kind;
  if (c.kind === "text") return { label: "text", now: oneLine(/^Text: ".*" → "(.*)"$/s.exec(title)?.[1] ?? "New words") };
  if (c.kind === "inspector") {
    const own = EDIT.exec(title);
    if (own) return { what: own[1]!, label: own[2]!, now: own[4] === undefined ? own[2]! : `${own[2]}: ${own[4]}` };
    const css = CSS_EDIT.exec(title);
    if (css) {
      const label = css[1]!.charAt(0).toUpperCase() + css[1]!.slice(1).replace(/-/g, " ");
      return { label, now: `${label}: ${css[2]!.replace(/var\(--([\w-]+)[^)]*\)/g, "$1")}` };
    }
    return { label: title, now: oneLine(title) };
  }
  const summary = c.summary && c.summary !== title ? oneLine(c.summary.split(/(?<=[.!?])\s/)[0]!) : "Changed";
  return { what: oneLine(saidWords(title)), label: summary, now: summary };
}

const placeOf = (src: string | undefined) => {
  const [, file, line] = /^(.+?)(?::(\d+)(?::\d+)?)?(?:#.*)?$/.exec(src ?? "") ?? [];
  return file ? { file, line: Number(line ?? 0) } : undefined;
};

/** The tag written at the step's place in the code, after the step. */
async function tagAt(s: Session, n: number, at: { file: string; line: number }): Promise<string | undefined> {
  if (!at.line) return undefined;
  const text = await fileAtCheckpoint(s, n, at.file).catch(() => null);
  return /<([A-Za-z][\w.]*)/.exec(text?.toString("utf8").split("\n")[at.line - 1] ?? "")?.[1];
}

/** What two designs changed differently, per page. A side left out is the original app. Steps they share, by a copy of the design or of one change, are not listed. */
export async function compareDesigns(a: Session | undefined, b: Session | undefined): Promise<DesignComparison> {
  // A step's time survives a copy and an update from the base branch; its commit does not.
  const live = (s: Session | undefined) => {
    if (!s) return [];
    const undone = revertedBy(s);
    const kept = s.checkpoints.flatMap((c, n) =>
      n >= 1 && n <= s.cur && !undone.has(n) && c.kind !== "revert" && c.kind !== "pick" && !keptPicture(c) ? [{ s, c, n }] : [],
    );
    const over = new Set(kept.flatMap((x) => x.c.copied?.over ?? []));
    return kept.filter((x) => !over.has(x.c.at));
  };
  const [ofA, ofB] = [live(a), live(b)];
  const ids = (c: Checkpoint) => [c.at, ...(c.copied?.at ?? [])];
  const has = (steps: typeof ofA) => new Set(steps.flatMap((x) => ids(x.c)));
  const [inA, inB] = [has(ofA), has(ofB)];
  type Row = DesignDifference & { said: { a: Map<string, string>; b: Map<string, string> } };
  const pages = new Map<string | null, Map<string, Row>>();
  for (const [side, steps, others] of [
    ["a", ofA, inB],
    ["b", ofB, inA],
  ] as const) {
    const mine = steps.filter((x) => !ids(x.c).some((at) => others.has(at)));
    const tags = await Promise.all(
      mine.map(({ s, c, n }) => {
        const at = placeOf(c.src);
        return at && !c.component && (c.kind === "text" || c.kind === "inspector") ? tagAt(s, n, at) : undefined;
      }),
    );
    for (const [i, { c, n }] of mine.entries()) {
      const { what, label, now } = inWords(c);
      const at = placeOf(c.src);
      const page = routePath(c.route) ?? null;
      const rows = pages.get(page) ?? new Map<string, Row>();
      pages.set(page, rows);
      // Changes to one element are one row. A change that names no place is the same as one asked for in the same words.
      const key = at ? `${at.file}:${at.line}` : (c.component ?? what ?? `${side}${n}`);
      const row = rows.get(key) ?? {
        what: c.component ?? what ?? tags[i] ?? "Part of the page",
        ...(at ? { src: at.line ? `${at.file}:${at.line}` : at.file } : {}),
        said: { a: new Map<string, string>(), b: new Map<string, string>() },
      };
      rows.set(key, row);
      row.said[side].set(label, now);
      row[side] = { steps: [...(row[side]?.steps ?? []), n], text: [...row.said[side].values()].join(", ") };
    }
  }
  return { pages: [...pages].map(([page, rows]) => ({ page, differences: [...rows.values()].map(({ said: _said, ...d }) => d) })) };
}

export interface CopyChange {
  from: Session;
  /** The steps of `from` to copy. */
  steps: number[];
  /** The design's own steps they take the place of. */
  over: number[];
}

/**
 * Copy a change of one design into another, as one step of it: the design's own steps in `over` come out first. Throws
 * {@link SessionConflictError}, with nothing changed, when the design changed the same lines in another way.
 */
export async function copyChange(to: Session, { from, steps, over }: CopyChange): Promise<Checkpoint> {
  const at = (s: Session, ns: number[]) => {
    for (const n of ns) if (!Number.isInteger(n) || n < 1 || n > s.cur) throw new DesignError("failed", "That change isn't there any more.");
    return ns.map((n) => s.checkpoints[n]!);
  };
  const [picked, replaced] = [
    at(
      from,
      [...steps].sort((x, y) => x - y),
    ),
    at(
      to,
      [...over].sort((x, y) => y - x),
    ),
  ];
  const patches = [];
  for (const c of replaced) patches.push(await stepPatch(to, to.checkpoints.indexOf(c), true));
  for (const c of picked) patches.push(await stepPatch(from, from.checkpoints.indexOf(c)));
  const last = picked.at(-1)!;
  const words = [...new Map(picked.map((c) => [inWords(c).label, inWords(c).now])).values()].join(", ");
  const { kind, prompt, summary, src, component, route } = last;
  const what = inWords(last).what ?? component;
  return applyStep(to, patches, {
    kind,
    ...(picked.length > 1 && what ? { prompt: `${what} · ${words}` } : prompt ? { prompt } : {}),
    ...(summary ? { summary } : {}),
    ...(src ? { src } : {}),
    ...(component ? { component } : {}),
    ...(route ? { route } : {}),
    copied: { at: picked.flatMap((c) => [c.at, ...(c.copied?.at ?? [])]), over: replaced.map((c) => c.at) },
  });
}
