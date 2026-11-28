// What scripts/edit-timings.mjs may put back in the app when a run ends (#1701), and nothing more.
//
// The run edits someone's working copy, and that person may be working in it at the same time. So the
// run never restores "the folder": it keeps a ledger of the files its own edits changed, with what each
// held before and after, and at the end it puts back a file only when the file still holds exactly what
// the run's own edit left there.
//
//   begin()        before an edit: note every path of the app that differs from the last commit, with
//                  its content (after a clean start that is nothing, or the person's own work).
//   record(files)  after the edit answered, with the files the product says that edit changed: each one
//                  that really changed since `begin()` goes into the ledger (before, after). A path that
//                  changed meanwhile and is not in the list is not the edit's: it is never touched.
//   byOthers(files) the product says someone else saved these files (it records such a save as a step of
//                  its own, also one made while an edit ran): they are no longer the run's to put back.
//   restore()      for each ledger file: unchanged since the run's edit → put back what was there before
//                  (a file the edit created is removed); already back → nothing; changed since, or saved
//                  by someone else → left as it is, named, with the git commands to look at it and undo it.
//
// Only an edit that finished is trusted that far. One that was stopped or failed half way (`finished:
// false`) may have written part of its change, and one that never answered has no list of files at all:
// what such an edit wrote cannot be told from a save the person made in those seconds, so its files are
// left alone and named, with the same commands. Everything here is synchronous (file reads, `git` through
// spawnSync), so `restore()` can also run from a process `exit` handler.
//
// A file's state is null (no such file), a Buffer (a regular file's bytes) or `{ link }` (a symbolic link
// and its target, never followed): a link the agent replaced comes back as that link, and nothing is ever
// written through a link the agent made. A file git ignores has no before the run can trust (git keeps
// nothing of it), so an edit's change to one is named and never put back or deleted.
//
// A path is only read as the app's, written, removed or given a folder when every folder on the way to it,
// from the app's own folder down, is a real folder of the app: not a symbolic link (checked with lstat,
// component by component, and checked again right before each write), and not outside the app's real
// folder. A path an edit reports that fails this (a folder the agent turned into a link, a path with `..`)
// is named and never touched, and missing folders are made one level at a time, never through a link.
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, sep } from "node:path";

const CHANGED = "it changed after this run's edit, so it may hold your own work";
const UNFINISHED = "an edit that did not finish wrote to it, and what that edit wrote cannot be told from a save of your own in those seconds";
const UNANSWERED = "an edit was running on it and never answered, so what that edit wrote cannot be told from your own changes";
const IGNORED = "git ignores it, so the run has no copy of what it held before this run's edit changed it; look at it yourself";
const OUTSIDE = "its path leads outside the app, so the run never touches it";

/** The folder the product keeps its own state in: never the run's to judge. */
const OWN_STATE = /(^|\/)\.inspa\//;

const isLink = (v) => v !== null && !Buffer.isBuffer(v);
const same = (a, b) => (a === null || b === null ? a === b : isLink(a) || isLink(b) ? isLink(a) && isLink(b) && a.link === b.link : a.equals(b));

function gitRaw(app, args) {
  return spawnSync("git", args, { cwd: app, encoding: "buffer", maxBuffer: 256 * 1024 * 1024 });
}

/** A file's state now: its bytes, `{ link }` for a symbolic link (not followed), or null when there is no such file. */
function onDisk(app, file) {
  const path = join(app, file);
  try {
    if (lstatSync(path).isSymbolicLink()) return { link: readlinkSync(path) };
    return readFileSync(path);
  } catch {
    return null;
  }
}

/** A file's state in the last commit, the same way; null when it is not in it. */
function inHead(app, file) {
  const r = gitRaw(app, ["--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", file]);
  const m = r.status === 0 ? /^(\d+) blob ([0-9a-f]+)\t/.exec(r.stdout.toString("utf8")) : null;
  if (!m) return null;
  const blob = gitRaw(app, ["cat-file", "blob", m[2]]);
  if (blob.status !== 0) return null;
  return m[1] === "120000" ? { link: blob.stdout.toString("utf8") } : blob.stdout;
}

/**
 * Why the run must not read, write, remove or make folders for `file` (an app path), or undefined when it may:
 * a folder on the way to it is a symbolic link or not a folder, or it lies outside the app's real folder.
 * Each folder is looked at with lstat from the app's folder down, so no link is followed. A folder that is
 * not there is fine (nothing beyond it can be a link): `makeFolders` makes it, checking again.
 */
export function unsafe(app, file) {
  if (appPath(app, file) !== file) return OUTSIDE;
  let at = app;
  for (const part of file.split("/").slice(0, -1)) {
    at = join(at, part);
    const shown = relative(app, at).split(sep).join("/");
    let st;
    try {
      st = lstatSync(at);
    } catch (err) {
      if (err?.code === "ENOENT") return undefined;
      return `its folder ${shown} cannot be looked at (${err?.code ?? err}), so the run never touches it`;
    }
    if (st.isSymbolicLink()) return `its folder ${shown} is a symbolic link, and the run never reads or writes through one`;
    if (!st.isDirectory()) return `${shown} is not a folder, so the run never touches it`;
  }
  try {
    const root = realpathSync(app);
    const parent = realpathSync(dirname(join(app, file)));
    if (parent !== root && !parent.startsWith(root + sep)) return OUTSIDE;
  } catch {
    /* a folder on the way is not there: nothing outside can be reached */
  }
  return undefined;
}

/** Make the missing folders on the way to `file`, one level at a time; throws when one turns out not to be a real folder. */
function makeFolders(app, file) {
  let at = app;
  for (const part of file.split("/").slice(0, -1)) {
    at = join(at, part);
    try {
      mkdirSync(at); // never recursive: each level is checked before the next is made inside it
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
    }
    const st = lstatSync(at);
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${part} is not a real folder`);
  }
}

/** True when git ignores the path (an untracked file matching an ignore rule). */
function ignored(app, file) {
  return gitRaw(app, ["check-ignore", "-q", "--", file]).status === 0;
}

/** A path as the ledger keys it: relative to the app, forward slashes; undefined for one outside the app. */
export function appPath(app, file) {
  if (typeof file !== "string" || !file) return undefined;
  const rel = normalize(isAbsolute(file) ? relative(app, file) : file).split(sep).join("/").replace(/^\.\//, "");
  return !rel || rel === "." || rel.startsWith("../") || rel === ".." || isAbsolute(rel) ? undefined : rel;
}

/**
 * Every path under the app that differs from the last commit (changed, deleted, staged, or new and not
 * ignored), with its content now (null: no such file). The product's own state folder is left out.
 */
export function dirtyState(app) {
  const names = new Set();
  for (const args of [
    ["ls-files", "-z", "--modified", "--deleted", "--others", "--exclude-standard", "--", "."],
    ["diff", "--cached", "--name-only", "-z", "--relative", "--", "."],
  ]) {
    const r = gitRaw(app, args);
    if (r.error || r.status !== 0) throw new Error(`git ${args[0]} failed in ${app}: ${r.error?.message ?? r.stderr.toString().trim()}`);
    for (const name of r.stdout.toString("utf8").split("\0")) if (name && !OWN_STATE.test(name)) names.add(name);
  }
  const state = new Map();
  for (const name of [...names].sort()) state.set(name, onDisk(app, name));
  return state;
}

export class Ledger {
  constructor(app) {
    this.app = app;
    /** file → { before, after, why? }: what the run's own edits did to it; `why` set = no longer the run's to put back. */
    this.files = new Map();
    /** The edit that is running: the state before it, and the files it was asked to change. */
    this.open = undefined;
    /** Edits that never answered: the same, kept for `restore()` to name. */
    this.unanswered = [];
    /** Files git ignores that an edit reported changing: named by `restore()`, never touched. */
    this.ignored = new Set();
    /** Paths an edit reported that the run may not touch (see `unsafe`): path → why. Named by `restore()`. */
    this.refused = new Map();
  }

  /** What `file` held in `state` (a `dirtyState`): a path that is not in it is as in the last commit. */
  held(state, file) {
    return state.has(file) ? state.get(file) : inHead(this.app, file);
  }

  /** Before an edit. `asked`: the files the agent is asked to change (the selected element's file). */
  begin(asked = []) {
    if (this.open) this.unanswered.push(this.open); // the edit before never answered
    const pre = dirtyState(this.app);
    const files = asked.map((f) => appPath(this.app, f)).filter(Boolean);
    // git keeps nothing of an ignored file, so the one the agent is asked to change is copied here.
    for (const file of files) if (!pre.has(file) && ignored(this.app, file)) pre.set(file, onDisk(this.app, file));
    this.open = { pre, asked: files };
  }

  /**
   * After the edit answered, with the files the product says it changed. `finished: false` for an edit
   * that was stopped or failed: what it wrote is not trusted to be only its own.
   */
  record(files, { finished = true } = {}) {
    const open = this.open;
    if (!open) return;
    this.open = undefined;
    const post = dirtyState(this.app);
    for (const raw of Array.isArray(files) ? files : []) {
      const file = appPath(this.app, raw);
      if (!file) {
        if (typeof raw === "string" && raw) this.refused.set(raw, OUTSIDE);
        continue;
      }
      if (OWN_STATE.test(`${file}/`) || OWN_STATE.test(file)) continue;
      const bad = unsafe(this.app, file);
      if (bad) {
        this.refused.set(file, bad);
        continue;
      }
      if (!post.has(file) && ignored(this.app, file)) {
        // Unchanged since a copy taken before the edit: nothing to say. Otherwise named, never put back.
        if (!(open.pre.has(file) && same(open.pre.get(file), onDisk(this.app, file)))) this.ignored.add(file);
        continue;
      }
      const before = this.held(open.pre, file);
      const after = this.held(post, file);
      if (same(before, after)) continue; // the edit says it changed it, and nothing is different: nothing to undo
      const entry = this.files.get(file);
      if (!entry) this.files.set(file, { before, after, ...(finished ? {} : { why: UNFINISHED }) });
      else if (!finished) entry.why ??= UNFINISHED;
      else if (same(before, entry.after)) entry.after = after; // the run's next edit of the same file
      else entry.why ??= CHANGED; // someone changed it between two of the run's edits
    }
  }

  /** The product says someone else saved these files: whatever they hold now is not the run's to put back. */
  byOthers(files) {
    for (const raw of Array.isArray(files) ? files : []) {
      const entry = this.files.get(appPath(this.app, raw));
      if (entry) entry.why ??= "someone else saved it during the run (Inspa recorded that save)";
    }
  }

  /**
   * Put back what the run's edits changed and nobody touched since. Returns what it did:
   * `restored` and `removed` (files), `left` ({ file, why }), and `commands` for the person to run
   * for the ones that were left. Safe to call again: a file that is already back is skipped.
   */
  restore() {
    const out = { restored: [], removed: [], left: [], commands: [] };
    const leave = (file, why, { commands = true } = {}) => {
      if (out.left.some((l) => l.file === file)) return;
      out.left.push({ file, why });
      // No command for an ignored file (git has nothing to show or put back) or for one behind a link (git refuses
      // paths beyond one, and an rm there would reach through it): nothing is offered to delete.
      if (!commands || ignored(this.app, file)) return;
      out.commands.push(`git -C ${quote(this.app)} diff -- ${quote(file)}`);
      out.commands.push(inHead(this.app, file) !== null ? `git -C ${quote(this.app)} checkout HEAD -- ${quote(file)}` : `rm ${quote(join(this.app, file))}`);
    };
    // First the edits that never answered, on the files as they are now: what changed while one ran cannot be
    // told from the person's own work. Their files are left, with that reason, and not put back below.
    const pending = [...this.unanswered, ...(this.open ? [this.open] : [])];
    for (const [file, why] of this.refused) leave(file, why, { commands: false });
    for (const { pre, asked } of pending) {
      for (const file of asked) {
        const bad = unsafe(this.app, file);
        if (bad) {
          // Never read through a link: whatever is there now is not the app's to judge.
          if (!same(this.held(pre, file), null) || onDisk(this.app, file) !== null) leave(file, bad, { commands: false });
          continue;
        }
        const entry = this.files.get(file);
        const now = onDisk(this.app, file);
        if (same(now, this.held(pre, file)) || (entry && same(now, entry.before))) continue; // it wrote nothing there
        leave(file, UNANSWERED);
      }
    }
    for (const file of [...this.ignored].sort()) leave(file, IGNORED);
    for (const [file, entry] of this.files) {
      if (out.left.some((l) => l.file === file)) continue;
      const bad = unsafe(this.app, file);
      if (bad) {
        leave(file, bad, { commands: false });
        continue;
      }
      const now = onDisk(this.app, file);
      if (same(now, entry.before)) continue; // already as it was (the product's own undo, or a call before this one)
      if (entry.why || !same(now, entry.after)) {
        leave(file, entry.why ?? CHANGED);
        continue;
      }
      const path = join(this.app, file);
      try {
        // Checked again right before anything is written: a folder may have become a link since the check above.
        const late = unsafe(this.app, file);
        if (late) {
          leave(file, late, { commands: false });
          continue;
        }
        if (entry.before !== null) makeFolders(this.app, file);
        // Never write through a link: whatever is there now is the run's own (it is exactly what its edit left).
        if (entry.before === null || isLink(entry.before) || isLink(now)) rmSync(path, { force: true });
        if (entry.before === null) out.removed.push(file);
        else {
          if (isLink(entry.before)) symlinkSync(entry.before.link, path);
          else writeFileSync(path, entry.before);
          out.restored.push(file);
        }
        this.files.delete(file); // it is as it was: a later edit of it starts a new entry
        // An edit still open on it wrote nothing there (checked above): from now on it holds what was put back.
        for (const p of pending) if (p.asked.includes(file)) p.pre.set(file, entry.before);
      } catch (err) {
        leave(file, `it could not be written (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    out.restored.sort();
    out.removed.sort();
    return out;
  }

  /** Paths that differ from the last commit and are not the run's as far as it can tell: listed, never touched. */
  others() {
    const mine = new Set([...this.files.keys(), ...this.unanswered.flatMap((u) => u.asked), ...(this.open?.asked ?? [])]);
    return [...dirtyState(this.app).keys()].filter((f) => !mine.has(f));
  }
}

function quote(s) {
  return /^[A-Za-z0-9_./:@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
