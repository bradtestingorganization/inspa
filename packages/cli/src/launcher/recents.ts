/**
 * Recent projects of the desktop launcher (#1483): which folders Inspa has opened, newest first.
 *
 * ## Interface
 * - `recentsPath(env?)`: `<configDir>/recents.json`, next to the launcher's other files (cloud-auth.ts `configDir`).
 * - `readRecents(file)`: the stored list. A missing file is an empty list. A file that is not a recents
 *   list (bad JSON, wrong shape) is moved aside to `recents.json.corrupt-<time>` and the list starts empty,
 *   so nothing a person might want back is overwritten.
 * - `recordRecent(file, folder, { replaces?, now? })`: put a project at the top with `lastOpened` now.
 *   The folder is stored by its real path, so two spellings of one folder (a symlink, a trailing slash) are
 *   one entry. At most {@link MAX_RECENTS} are kept. `replaces` drops another entry in the same write (the
 *   project moved and was located again). Throws the same `OpenError` as opening would for a folder that is
 *   not a project.
 * - `removeRecent(file, folder)`: take one entry off the list. It never touches the folder itself.
 * - `listRecents(file)`: the list as the launcher shows it: each entry plus `missing` (its folder is gone).
 *   A missing project stays on the list until a person removes it.
 *
 * ## What is stored
 * `{ path, name, repo?, lastOpened, framework }` and nothing else: no env values, no tokens, no log text.
 * `repo` is `owner/name` read from the project's `origin` remote; the remote's URL (which can carry a
 * password) is never stored. The file is written atomically (a temp file, then a rename) with mode 0600 in
 * a 0700 folder, as github-auth.ts writes its own.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { configDir, type Env } from "../config-dir.js";
import { checkProjectFolder, projectFramework, type OpenableFramework } from "./session.js";

export interface RecentProject {
  /** The project folder's real path: the key of the entry. */
  path: string;
  /** The folder's own name. */
  name: string;
  /** `owner/name` of the `origin` remote, when the project has one. */
  repo?: string;
  /** ISO time of the last open. */
  lastOpened: string;
  /** What the app is, as the launcher's gate reads it (#1388): vite, next, cra, webpack, ..., "html" for a static site. */
  framework: OpenableFramework;
}

export interface ListedRecent extends RecentProject {
  /** The folder is no longer there (moved, deleted, a disk that is not plugged in). */
  missing: boolean;
}

export const MAX_RECENTS = 20;
const FRAMEWORKS = new Set<OpenableFramework>(["vite", "next", "react-router", "remix", "astro", "cra", "webpack", "html", "unknown"]);
const MAX_FIELD_CHARS = 4096;

export const recentsPath = (env: Env = process.env) => path.join(configDir(env), "recents.json");

const shortText = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= MAX_FIELD_CHARS;

/** One stored entry with only the fields this module writes, or null when it is not one. */
function entryOf(v: unknown): RecentProject | null {
  const e = v as Partial<RecentProject> | null;
  if (!e || typeof e !== "object") return null;
  if (!shortText(e.path) || !path.isAbsolute(e.path) || !shortText(e.name) || !shortText(e.lastOpened) || Number.isNaN(Date.parse(e.lastOpened))) return null;
  if (!e.framework || !FRAMEWORKS.has(e.framework)) return null;
  return { path: e.path, name: e.name, ...(shortText(e.repo) ? { repo: e.repo } : {}), lastOpened: e.lastOpened, framework: e.framework };
}

function newestFirst(list: RecentProject[]): RecentProject[] {
  const seen = new Set<string>();
  return [...list]
    .sort((a, b) => Date.parse(b.lastOpened) - Date.parse(a.lastOpened))
    .filter((e) => !seen.has(e.path) && seen.add(e.path))
    .slice(0, MAX_RECENTS);
}

export function readRecents(file: string): RecentProject[] {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  try {
    const data = JSON.parse(raw) as { projects?: unknown } | null;
    if (!data || !Array.isArray(data.projects)) throw new Error("not a recents list");
    const entries = data.projects.map(entryOf);
    if (entries.some((e) => e === null)) throw new Error("not a recents list");
    return newestFirst(entries as RecentProject[]);
  } catch {
    try {
      renameSync(file, `${file}.corrupt-${Date.now()}`);
    } catch {
      /* could not move it; the next write replaces it */
    }
    return [];
  }
}

function writeRecents(file: string, projects: RecentProject[]): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify({ version: 1, projects }, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** The real path when the folder is there, else the path as written (a missing folder has no real path). */
function keyOf(folder: string): string {
  const resolved = path.resolve(folder);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * `owner/name` from the `origin` remote in `<root>/.git/config`, or undefined. Only those two words are
 * taken: a remote URL may hold a token (`https://user:<token>@host/owner/name.git`), and that part is dropped.
 */
export function repoOf(root: string): string | undefined {
  let config: string;
  try {
    config = readFileSync(path.join(root, ".git", "config"), "utf8");
  } catch {
    return undefined; // no repository, or a worktree whose .git is a file
  }
  const section = /\[remote\s+"origin"\]([^[]*)/.exec(config)?.[1];
  const url = section ? /^\s*url\s*=\s*(\S+)\s*$/m.exec(section)?.[1] : undefined;
  const found = url ? /[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url) : null;
  return found ? `${found[1]}/${found[2]}` : undefined;
}

export function recordRecent(file: string, folder: string, opts: { replaces?: string; now?: Date; url?: string } = {}): RecentProject[] {
  const root = checkProjectFolder(path.resolve(folder), opts.url ? { url: opts.url } : {});
  const repo = repoOf(root);
  const entry: RecentProject = {
    path: root,
    name: path.basename(root) || root,
    ...(repo ? { repo } : {}),
    lastOpened: (opts.now ?? new Date()).toISOString(),
    framework: projectFramework(root),
  };
  const dropped = new Set([root, ...(opts.replaces ? [keyOf(opts.replaces), path.resolve(opts.replaces)] : [])]);
  const projects = newestFirst([entry, ...readRecents(file).filter((e) => !dropped.has(e.path))]);
  writeRecents(file, projects);
  return projects;
}

export function removeRecent(file: string, folder: string): RecentProject[] {
  const before = readRecents(file);
  const dropped = new Set([keyOf(folder), path.resolve(folder)]);
  const projects = before.filter((e) => !dropped.has(e.path));
  if (projects.length !== before.length) writeRecents(file, projects);
  return projects;
}

function isFolder(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function listRecents(file: string): ListedRecent[] {
  return readRecents(file).map((e) => ({ ...e, missing: !isFolder(e.path) }));
}
