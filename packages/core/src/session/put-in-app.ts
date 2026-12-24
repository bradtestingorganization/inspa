/**
 * Putting a design into the user's own folder, and taking it out again.
 *
 *   const plan = await planPutIn(root, design);               // what would happen to each file; reads only
 *   await putInApp(root, design, { picks: { "a.tsx": "mine" } });
 *   await takeOut(root, design);                               // the last one, with later work in those files kept
 *
 * The user's files may have work that is not committed, or have moved on since the design started. So each file is a
 * three-way merge of what the design started from, what is on disk and what the design has. Lines both changed are
 * never settled here: without a pick for that file nothing is written ({@link SessionConflictError}). Nothing is
 * committed, and the user's index, branch and stash are not touched.
 *
 * What was put in is kept in the design's own folder (`.inspa/put-in.json`), its git objects under
 * `refs/inspa/put-in/<session id>`, so both go when the design is deleted.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeFileAtomic } from "../atomic-write.js";
import { repoPaths } from "../edit/git.js";
import { SCRATCH_DIR } from "../scratch.js";
import { designContents, withEntries } from "./contents.js";
import { SESSION_REF_ROOT, SessionConflictError, writeDifference, type Session } from "./session.js";

/** Whose lines go in where both changed the same ones. */
export type PutInPick = "mine" | "design";

export interface PutInFile {
  /** Relative to the app's folder. */
  file: string;
  change: "added" | "changed" | "deleted";
  /** The user changed it too, in other places: both are kept. */
  merged?: true;
  /**
   * It needs a pick. `lines`: both changed the same lines, and the pick is only about those. The rest are about the
   * whole file: `both-added`, `deleted-here`, `deleted-in-design`, or `whole` (a picture, say).
   */
  clash?: "lines" | "both-added" | "deleted-here" | "deleted-in-design" | "whole";
}

export interface PutInPlan {
  /** Files that would change. */
  files: PutInFile[];
  /** The last time it was put in, when it can be taken out. */
  last?: { at: string; files: string[] };
}

interface PutIn {
  at: string;
  /** App files this one wrote, relative to the app's folder. */
  files: string[];
  /** Git trees: the design as it was put in, and `files` in the user's folder before and after. */
  design: string;
  before: string;
  after: string;
}

/** A file in a tree: `mode sha`, or undefined when it has none. */
type Entry = { mode: string; sha: string } | undefined;

const IDENTITY = { GIT_AUTHOR_NAME: "Inspa", GIT_AUTHOR_EMAIL: "inspa@localhost", GIT_COMMITTER_NAME: "Inspa", GIT_COMMITTER_EMAIL: "inspa@localhost" };

function git(cwd: string, args: string[], o: { env?: Record<string, string>; input?: string; ok?: (code: number) => boolean } = {}) {
  return new Promise<{ code: number; out: Buffer }>((done, fail) => {
    const child = spawn("git", args, { cwd, env: { ...process.env, ...o.env }, windowsHide: true });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", fail);
    child.on("close", (code) => {
      if (code !== null && (o.ok ?? ((c) => c === 0))(code)) done({ code, out: Buffer.concat(out) });
      else fail(new Error(`git ${args.find((a) => /^[a-z]/.test(a) && !a.includes("="))} failed: ${err.trim()}`));
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(o.input ?? "");
  });
}
const text = async (...a: Parameters<typeof git>) => (await git(...a)).out.toString().trim();

async function inTemp<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "inspa-put-in-"));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

const recordFile = (s: Session) => path.join(s.root, SCRATCH_DIR, "put-in.json");
const refOf = (s: Session) => `${SESSION_REF_ROOT}put-in/${s.id}`;

async function readPutIns(s: Session): Promise<PutIn[]> {
  try {
    const list = JSON.parse(await readFile(recordFile(s), "utf8")) as unknown;
    return Array.isArray(list) ? (list as PutIn[]) : [];
  } catch {
    return [];
  }
}

async function savePutIns(s: Session, list: readonly PutIn[]): Promise<void> {
  if (list.length) {
    // One commit that holds every tree, so git does not clean them away.
    const commit = (tree: string, ...parents: string[]) =>
      text(s.root, ["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "inspa: put in the app"], { env: IDENTITY });
    const trees = [...new Set(list.flatMap((p) => [p.design, p.before, p.after]))];
    const held = await Promise.all(trees.map((t) => commit(t)));
    await git(s.root, ["update-ref", refOf(s), await commit(trees[0]!, ...held)]);
  }
  await writeFileAtomic(recordFile(s), `${JSON.stringify(list, null, 2)}\n`);
}

/** `tree` with `paths` (from the top of the repo) as they are on disk. The user's index is not used. */
const diskTree = (top: string, tree: string, paths: readonly string[]) =>
  inTemp(async (dir) => {
    const env = { GIT_INDEX_FILE: path.join(dir, "index") };
    await git(top, ["read-tree", tree], { env });
    if (paths.length)
      await git(top, ["-c", "core.safecrlf=false", "update-index", "--add", "--remove", "-z", "--stdin"], { env, input: paths.map((p) => `${p}\0`).join("") });
    return text(top, ["write-tree"], { env });
  });

async function entriesOf(top: string, tree: string, paths: readonly string[]): Promise<(file: string) => Entry> {
  const map = new Map<string, Entry>();
  // In parts: a command line has a longest length.
  for (let i = 0; i < paths.length; i += 100) {
    const { out } = await git(top, ["--literal-pathspecs", "ls-tree", "-r", "-z", "--full-tree", tree, "--", ...paths.slice(i, i + 100)]);
    for (const line of out.toString().split("\0").filter(Boolean)) {
      const [mode = "", , sha = ""] = line.slice(0, line.indexOf("\t")).split(" ");
      map.set(line.slice(line.indexOf("\t") + 1), { mode, sha });
    }
  }
  return (file) => map.get(file);
}

const same = (a: Entry, b: Entry) => a?.sha === b?.sha && a?.mode === b?.mode;
const isFile = (e: Entry) => !e || e.mode.startsWith("100");

type Merged = { entry: Entry; merged?: true; clash?: PutInFile["clash"] };

/** One file, merged: `mine` is on disk, `theirs` comes in, both from `base`. With a clash, `entry` is as `pick` says. */
async function mergeFile(top: string, base: Entry, mine: Entry, theirs: Entry, pick?: PutInPick): Promise<Merged> {
  if (same(mine, theirs) || same(base, theirs)) return { entry: mine };
  if (same(base, mine)) return { entry: theirs };
  const whole = (clash: PutInFile["clash"]): Merged => ({ entry: pick === "design" ? theirs : mine, clash });
  if (!theirs) return whole("deleted-in-design");
  if (!mine) return whole("deleted-here");
  if (!base) return whole("both-added");
  if (![base, mine, theirs].every(isFile)) return whole("whole");
  return inTemp(async (dir) => {
    const at = async (name: string, e: Entry) => {
      await writeFile(path.join(dir, name), (await git(top, ["cat-file", "blob", e!.sha])).out);
      return name;
    };
    const names = [await at("mine", mine), await at("base", base), await at("design", theirs)];
    // Its exit code is how many places clash, and 255 when the files are not text.
    const run = (...how: string[]) => git(dir, ["merge-file", "-p", "-q", ...how, ...names], { ok: () => true });
    let r = await run();
    if (r.code > 127) return whole("whole");
    const clash = r.code > 0;
    if (clash) r = await run(pick === "design" ? "--theirs" : "--ours");
    const file = path.join(dir, "merged");
    await writeFile(file, r.out);
    const sha = await text(top, ["hash-object", "-w", "--no-filters", file]);
    const entry = { sha, mode: theirs.mode === base.mode ? mine.mode : theirs.mode };
    return clash ? { entry, clash: "lines" } : { entry, merged: true };
  });
}

interface Work {
  top: string;
  prefix: string;
  design: string;
  before: string;
  after: string;
  files: PutInFile[];
  puts: PutIn[];
}

async function work(root: string, s: Session, picks: Readonly<Record<string, PutInPick>> = {}): Promise<Work> {
  const [{ top, prefix }, { files: ours, base, tree }, puts] = await Promise.all([repoPaths(root), designContents(s), readPutIns(s)]);
  // A file from an earlier time counts too: the design may have put it back since.
  const files = [...new Set([...ours.map((f) => f.file), ...puts.flatMap((p) => p.files)])].sort();
  const paths = files.map((f) => prefix + f);
  const last = puts.at(-1);
  const before = await diskTree(top, base, paths);
  const [inBase, inDesign, onDisk, inLast, wasBefore, wasAfter] = await Promise.all(
    [base, tree, before, last?.design ?? base, last?.before ?? base, last?.after ?? base].map((t) => entriesOf(top, t, paths)),
  );
  const out: PutInFile[] = [];
  const entries: Array<{ path: string; mode: string; sha: string }> = [];
  for (const [i, file] of files.entries()) {
    const at = paths[i]!;
    const mine = onDisk!(at);
    // Put in before, and still there: only what the design changed since then is new. Taken out by hand: all of it is.
    const isIn = !!last && !same(mine, inBase!(at)) && !(last.files.includes(file) && same(mine, wasBefore!(at)) && !same(mine, wasAfter!(at)));
    const { entry, merged, clash } = await mergeFile(top, (isIn ? inLast : inBase)!(at), mine, inDesign!(at), picks[file]);
    if (!clash && same(entry, mine)) continue;
    // A pick for the user's own whole file leaves it alone.
    if (!same(entry, mine)) entries.push({ path: at, ...(entry ?? { mode: "000000", sha: "0".repeat(40) }) });
    out.push({ file, change: !inDesign!(at) ? "deleted" : !mine ? "added" : "changed", ...(merged ? { merged } : {}), ...(clash ? { clash } : {}) });
  }
  return { top, prefix, design: tree, before, after: entries.length ? await withEntries(top, before, entries) : before, files: out, puts };
}

const lastOf = (puts: readonly PutIn[]) => {
  const last = puts.at(-1);
  return last ? { last: { at: last.at, files: last.files } } : {};
};

/** Whether any of what was last put in is still in the user's folder. */
async function isStillIn(root: string, s: Session, last: PutIn): Promise<boolean> {
  const { top, prefix } = await repoPaths(root);
  const paths = last.files.map((f) => prefix + f);
  const [now, before] = await Promise.all([entriesOf(top, await diskTree(top, last.before, paths), paths), entriesOf(top, last.before, paths)]);
  return paths.some((p) => !same(now(p), before(p)));
}

/** What putting the design in the user's folder would do. Reads only. */
export async function planPutIn(root: string, s: Session): Promise<PutInPlan> {
  const { files, puts } = await work(root, s);
  const last = puts.at(-1);
  return { files, ...(last && (await isStillIn(root, s, last)) ? lastOf(puts) : {}) };
}

/** All of the design is in the user's folder: it was put there, has not changed since, and was not taken out by hand. */
export async function isInApp(root: string, s: Session): Promise<boolean> {
  const last = (await readPutIns(s)).at(-1);
  return !!last && (await designContents(s)).tree === last.design && (await isStillIn(root, s, last));
}

export interface PutInOptions {
  picks?: Readonly<Record<string, PutInPick>>;
  /**
   * Runs once the files are written (installing packages, say). `writes`: other files it may change, relative to the
   * app's folder, which are put back too when the design is taken out.
   */
  then?: { writes: readonly string[]; run: (files: string[]) => Promise<void> };
}

/** Puts the design's changes in the user's files; the files written. A clash without a pick throws, with nothing changed. */
export async function putInApp(root: string, s: Session, { picks, then }: PutInOptions = {}): Promise<string[]> {
  const w = await work(root, s, picks);
  const open = w.files.filter((f) => f.clash && !picks?.[f.file]).map((f) => f.file);
  if (open.length) throw new SessionConflictError(open, `You changed ${open.join(", ")} in the same place. Pick what to keep. Nothing was changed.`);
  const paths = w.files.map((f) => f.file);
  const files = await changed(root, w.before, w.after);
  if (!files.length) {
    // Every clash was settled for the user's own: remembered, so it isn't asked again.
    if (paths.length) await savePutIns(s, [...w.puts, { at: new Date().toISOString(), files: paths, design: w.design, before: w.before, after: w.after }]);
    return [];
  }
  const also = (then?.writes ?? []).filter((f) => !paths.includes(f));
  const before = also.length
    ? await diskTree(
        w.top,
        w.before,
        [...also].map((f) => w.prefix + f),
      )
    : w.before;
  const put = { at: new Date().toISOString(), files: paths, design: w.design, before, after: w.after };
  // Written down first: if Inspa stops half way, it can still be taken out.
  await savePutIns(s, [...w.puts, put]);
  try {
    await writeAll(root, w.before, w.after);
  } catch (e) {
    await savePutIns(s, w.puts).catch(() => undefined);
    throw e;
  }
  await then?.run(files);
  if (then) {
    const all = [...paths, ...also];
    const after = await diskTree(
      w.top,
      w.after,
      all.map((f) => w.prefix + f),
    );
    await savePutIns(s, [...w.puts, { ...put, files: all, after }]);
  }
  return files;
}

/**
 * Takes out what was last put in: those files as they were before, with what the user changed in them since. The files
 * written. When the user changed the same lines since, it throws {@link SessionConflictError} and changes nothing.
 */
export async function takeOut(root: string, s: Session, then?: (files: string[]) => Promise<void>): Promise<string[]> {
  const puts = await readPutIns(s);
  const last = puts.at(-1);
  if (!last) return [];
  const { top, prefix } = await repoPaths(root);
  const paths = last.files.map((f) => prefix + f);
  const now = await diskTree(top, last.after, paths);
  const [after, mine, before] = await Promise.all([last.after, now, last.before].map((t) => entriesOf(top, t, paths)));
  const clashes: string[] = [];
  const entries: Array<{ path: string; mode: string; sha: string }> = [];
  for (const [i, at] of paths.entries()) {
    const { entry, clash } = await mergeFile(top, after!(at), mine!(at), before!(at));
    if (clash) clashes.push(last.files[i]!);
    else if (!same(entry, mine!(at))) entries.push({ path: at, ...(entry ?? { mode: "000000", sha: "0".repeat(40) }) });
  }
  if (clashes.length)
    throw new SessionConflictError(clashes, `You changed ${clashes.join(", ")} since, in the same place, so it wasn't undone. Nothing was changed.`);
  const to = entries.length ? await withEntries(top, now, entries) : now;
  const files = await changed(root, now, to);
  await writeAll(root, now, to);
  await savePutIns(s, puts.slice(0, -1));
  if (files.length) await then?.(files);
  return files;
}

/** Files under the app's folder that differ between two trees. */
async function changed(root: string, a: string, b: string): Promise<string[]> {
  if (a === b) return [];
  const { out } = await git(root, ["diff-tree", "-r", "-z", "--no-renames", "--name-only", "--relative", a, b]);
  return out.toString().split("\0").filter(Boolean);
}

/** Writes what differs, all of it or none. */
async function writeAll(root: string, from: string, to: string): Promise<void> {
  try {
    await writeDifference(root, from, to);
  } catch (e) {
    await writeDifference(root, to, from).catch(() => undefined);
    const { code } = e as NodeJS.ErrnoException;
    if (code === "EACCES" || code === "EPERM" || code === "EROFS" || code === "EBUSY")
      throw new Error("Inspa isn't allowed to write in your app's folder, or another program is using a file in it. Nothing was changed.", { cause: e });
    if (code === "ENOSPC") throw new Error("There isn't enough room on that disk. Nothing was changed.", { cause: e });
    throw e;
  }
}
