/**
 * Home's Drafts (#1182; master doc › C02 Home "Drafts · no repo", Terms › Draft): every draft on this computer.
 *
 * A draft is its own folder under the projects folder (`~/Inspa/<name>`, `projectsRoot()`) with no repo: a folder
 * with no git, or local git with no remote (the rule #1150 / PR #1176 set for `/api/draft-scene`). A folder whose git
 * has a remote is a repo project and is never listed here.
 *
 * For each draft Home shows its frame count (the top-level frames in `inspa/canvas.json`, #1150's canvas document;
 * a missing or unreadable document counts 0), when it was last opened, and its context count
 * (`<draft>/inspa/context/`, {@link draftContextDir}).
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { draftContextDir, listContextIn } from "./context-store.js";
import { projectsRoot } from "./launcher/clone.js";

/** The canvas document, relative to a draft's folder (core `draft-scene.ts` `CANVAS_DOC_PATH`). */
const CANVAS_DOC = path.join("inspa", "canvas.json");

/**
 * A draft's own Home record (#1258), relative to its folder: `{ "name"?: string, "thrownAwayAt"?: ISO time }`. It lives
 * in the draft's `inspa/` like the rest of the draft, so the drafts workspace stays the only store; a missing or
 * unreadable record is a draft named after its folder that was never thrown away.
 */
export const DRAFT_HOME_RECORD = path.join("inspa", "draft.json");

/** How long a thrown-away draft waits in Recently thrown away before it is removed. */
export const THROWN_AWAY_DAYS = 30;
const THROWN_AWAY_MS = THROWN_AWAY_DAYS * 24 * 60 * 60 * 1000;

/** The longest draft name Home takes (protocol `updateHomeDraftCommand`). */
export const MAX_DRAFT_NAME = 80;

/** A refusal in plain words: `not-found` (no such draft) or `invalid` (a name Home can't take). */
export class DraftHomeError extends Error {
  constructor(
    readonly code: "not-found" | "invalid",
    message: string,
  ) {
    super(message);
    this.name = "DraftHomeError";
  }
}

interface DraftHomeRecord {
  name?: string;
  thrownAwayAt?: string;
}

function readRecord(dir: string): DraftHomeRecord {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(path.join(dir, DRAFT_HOME_RECORD), "utf8"),
    );
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const r = raw as Record<string, unknown>;
    const name =
      typeof r.name === "string" && r.name.trim()
        ? r.name.trim().slice(0, MAX_DRAFT_NAME)
        : undefined;
    const thrownAwayAt =
      typeof r.thrownAwayAt === "string" &&
      !Number.isNaN(Date.parse(r.thrownAwayAt))
        ? r.thrownAwayAt
        : undefined;
    return {
      ...(name ? { name } : {}),
      ...(thrownAwayAt ? { thrownAwayAt } : {}),
    };
  } catch {
    return {};
  }
}

/** The name a draft was given on Home (#1258), or undefined when it has none (the editor shows the project's name). */
export function draftHomeName(dir: string | undefined): string | undefined {
  return dir ? readRecord(dir).name : undefined;
}

/**
 * Write the record, keeping what the draft's `inspa/` folder says about when it was last opened: renaming or throwing
 * away a draft is not opening it, so Home's order doesn't move.
 */
function writeRecord(dir: string, record: DraftHomeRecord): void {
  const inspaDir = path.join(dir, "inspa");
  let before: { atime: Date; mtime: Date } | undefined;
  try {
    const st = statSync(inspaDir);
    before = { atime: st.atime, mtime: st.mtime };
  } catch {
    before = undefined;
  }
  mkdirSync(inspaDir, { recursive: true });
  const file = path.join(dir, DRAFT_HOME_RECORD);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, file);
  try {
    if (before) utimesSync(inspaDir, before.atime, before.mtime);
    else utimesSync(inspaDir, statSync(dir).atime, statSync(dir).mtime);
  } catch {
    // Only the order on Home is at stake.
  }
}

export interface DraftListing {
  /** The draft's folder name under the projects folder; the key `?draft=` and Home's `draft:` items use. */
  id: string;
  name: string;
  /** The draft's folder. */
  path: string;
  /** ISO time the draft was last opened or saved. */
  lastOpened: string;
  /** Top-level frames in its canvas document. */
  frames: number;
  /** What is in its `inspa/context/`. */
  context: number;
}

/** A draft in Recently thrown away (#1258). */
export interface ThrownAwayDraft extends DraftListing {
  /** ISO time it was thrown away. */
  thrownAwayAt: string;
  /** ISO time it is removed for good, {@link THROWN_AWAY_DAYS} later. */
  expiresAt: string;
}

/** Home's drafts: the live ones and Recently thrown away (protocol `listHomeDraftsCommand`). */
export interface HomeDraftsListing {
  drafts: DraftListing[];
  thrownAway: ThrownAwayDraft[];
}

/** True when `dir` has git with at least one remote, so it is a repo project, not a draft. */
function hasRemote(dir: string): boolean {
  if (!existsSync(path.join(dir, ".git"))) return false;
  try {
    return (
      execFileSync("git", ["remote"], {
        cwd: dir,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() !== ""
    );
  } catch {
    // Git that can't answer is no repo we can push to: still a draft.
    return false;
  }
}

/** Top-level frames in the canvas document; a missing or corrupt one counts 0, never a crash. */
export function frameCount(dir: string): number {
  try {
    const doc: unknown = JSON.parse(
      readFileSync(path.join(dir, CANVAS_DOC), "utf8"),
    );
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return 0;
    const frames = (doc as { frames?: unknown }).frames;
    return frames && typeof frames === "object" && !Array.isArray(frames)
      ? Object.keys(frames).length
      : 0;
  } catch {
    return 0;
  }
}

function lastOpened(dir: string): string {
  const times = [
    dir,
    path.join(dir, "inspa"),
    path.join(dir, CANVAS_DOC),
    path.join(dir, ".inspa"),
  ].map((p) => {
    try {
      return statSync(p).mtimeMs;
    } catch {
      return 0;
    }
  });
  return new Date(Math.max(...times)).toISOString();
}

type AnyDraft = DraftListing & { thrownAwayAt?: string };

/** Every draft folder under `root`, thrown away or not. */
function allDrafts(root: string): AnyDraft[] {
  let names: string[];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name);
  } catch {
    return [];
  }
  return names
    .map((id) => path.join(root, id))
    .filter((dir) => !hasRemote(dir))
    .map((dir) => {
      const id = path.basename(dir);
      const record = readRecord(dir);
      return {
        id,
        name: record.name ?? id,
        path: dir,
        lastOpened: lastOpened(dir),
        frames: frameCount(dir),
        context: listContextIn(draftContextDir(root, id)).length,
        ...(record.thrownAwayAt ? { thrownAwayAt: record.thrownAwayAt } : {}),
      };
    })
    .sort(
      (a, b) =>
        b.lastOpened.localeCompare(a.lastOpened) || a.id.localeCompare(b.id),
    );
}

const live = (d: AnyDraft): DraftListing => ({
  id: d.id,
  name: d.name,
  path: d.path,
  lastOpened: d.lastOpened,
  frames: d.frames,
  context: d.context,
});

/** Every draft under `root` (default the projects folder) that isn't thrown away, most recently opened first. */
export function listDrafts(root: string = projectsRoot()): DraftListing[] {
  return allDrafts(root)
    .filter((d) => !d.thrownAwayAt)
    .map(live);
}

/** The listed draft with this id, or undefined: `?draft=` only ever names a folder from the listing. */
export function findDraft(
  id: string,
  root: string = projectsRoot(),
): DraftListing | undefined {
  return listDrafts(root).find((d) => d.id === id);
}

/** A draft folder by id, thrown away or not; a name that isn't one folder under `root` is no draft. */
function draftFolder(root: string, id: string): AnyDraft {
  const found =
    id && path.basename(id) === id && !id.startsWith(".")
      ? allDrafts(root).find((d) => d.id === id)
      : undefined;
  if (!found)
    throw new DraftHomeError(
      "not-found",
      "There is no draft with that name on this computer.",
    );
  return found;
}

/**
 * Home's drafts and Recently thrown away (#1258). A draft thrown away more than {@link THROWN_AWAY_DAYS} days before
 * `now` is removed for good here; `onRemoved` hears each one (Home unfiles it from its folder).
 */
export function listHomeDrafts(
  root: string = projectsRoot(),
  now: number = Date.now(),
  onRemoved?: (d: DraftListing) => void,
): HomeDraftsListing {
  const drafts: DraftListing[] = [];
  const thrownAway: ThrownAwayDraft[] = [];
  for (const d of allDrafts(root)) {
    if (!d.thrownAwayAt) {
      drafts.push(live(d));
      continue;
    }
    const expires = Date.parse(d.thrownAwayAt) + THROWN_AWAY_MS;
    if (expires <= now) {
      removeDraftFolder(root, d.path);
      onRemoved?.(live(d));
      continue;
    }
    thrownAway.push({
      ...live(d),
      thrownAwayAt: d.thrownAwayAt,
      expiresAt: new Date(expires).toISOString(),
    });
  }
  thrownAway.sort(
    (a, b) =>
      b.thrownAwayAt.localeCompare(a.thrownAwayAt) || a.id.localeCompare(b.id),
  );
  return { drafts, thrownAway };
}

/** Remove a draft folder for good, only ever one folder directly under `root`. */
function removeDraftFolder(root: string, dir: string): void {
  const rel = path.relative(path.resolve(root), path.resolve(dir));
  if (
    !rel ||
    rel.startsWith("..") ||
    path.isAbsolute(rel) ||
    rel.includes(path.sep)
  )
    return;
  rmSync(dir, { recursive: true, force: true });
}

/** Rename a draft on Home. Only its Home record changes: its folder, drawing and context stay where they are. */
export function renameDraft(
  root: string,
  id: string,
  name: string,
): DraftListing {
  const d = draftFolder(root, id);
  const clean = name.trim();
  if (!clean || clean.length > MAX_DRAFT_NAME)
    throw new DraftHomeError(
      "invalid",
      `A draft needs a name of at most ${MAX_DRAFT_NAME} characters.`,
    );
  writeRecord(d.path, { ...readRecord(d.path), name: clean });
  return { ...live(d), name: clean };
}

/** "Welcome copy", "Welcome copy 2", …: the first name no live draft has. */
function copyName(root: string, name: string): string {
  const taken = new Set(allDrafts(root).map((d) => d.name));
  const base = `${name.slice(0, MAX_DRAFT_NAME - 7)} copy`;
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

/** "welcome-copy", "welcome-copy-2", …: the first folder name not already under `root`. */
function copyId(root: string, id: string): string {
  const base = `${id}-copy`;
  if (!existsSync(path.join(root, base))) return base;
  for (let n = 2; ; n++)
    if (!existsSync(path.join(root, `${base}-${n}`))) return `${base}-${n}`;
}

/** What a duplicate leaves behind: local history and installed packages, which a draft's copy doesn't need. */
const NOT_COPIED = new Set([
  ".git",
  "node_modules",
  path.basename(DRAFT_HOME_RECORD),
]);

/**
 * Duplicate a draft: a new draft folder beside it with its drawing (`inspa/canvas.json`), its intent and its context,
 * named "<name> copy". The copy is never thrown away, even when the original is.
 */
export function duplicateDraft(root: string, id: string): DraftListing {
  const d = draftFolder(root, id);
  const newId = copyId(root, d.id);
  const dest = path.join(root, newId);
  const name = copyName(root, d.name);
  cpSync(d.path, dest, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(d.path, src);
      if (!rel) return true;
      const top = rel.split(path.sep)[0] ?? "";
      if (top === ".git" || top === "node_modules") return false;
      return !(rel === DRAFT_HOME_RECORD || NOT_COPIED.has(rel));
    },
  });
  writeRecord(dest, { name });
  const now = new Date();
  try {
    utimesSync(path.join(dest, "inspa"), now, now);
  } catch {
    // A draft with no inspa/ yet still opens.
  }
  const copy = allDrafts(root).find((x) => x.id === newId);
  if (!copy)
    throw new DraftHomeError("not-found", "The copy couldn't be made.");
  return live(copy);
}

/** Throw a draft away: it waits in Recently thrown away for {@link THROWN_AWAY_DAYS} days. Nothing is deleted yet. */
export function throwAwayDraft(
  root: string,
  id: string,
  now: number = Date.now(),
): DraftListing {
  const d = draftFolder(root, id);
  if (!d.thrownAwayAt)
    writeRecord(d.path, {
      ...readRecord(d.path),
      thrownAwayAt: new Date(now).toISOString(),
    });
  return live(d);
}

/** Bring a draft back from Recently thrown away, where it was: same folder, same name, same Home folder. */
export function restoreDraft(root: string, id: string): DraftListing {
  const d = draftFolder(root, id);
  const { thrownAwayAt: _gone, ...rest } = readRecord(d.path);
  writeRecord(d.path, rest);
  return live(d);
}
