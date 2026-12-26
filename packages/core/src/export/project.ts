/**
 * Taking work out without GitHub: the project's code as a folder or a zip, and a design's changes as a patch. In a
 * design it is the design's current step; in the original app it is the user's folder as it is. Never in either:
 * secrets, installed packages, build output, and Inspa's own files.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isSecretPath } from "@inspa/agents";
import { DESIGN_DIR } from "../design-workspace.js";
import { isGeneratedOutput, repoPaths } from "../edit/git.js";
import { SCRATCH_DIR } from "../scratch.js";
import { designContents, withoutNextBlocks } from "../session/contents.js";
import { startedHere } from "../session/designs.js";
import { listSessions, type Session } from "../session/session.js";
import { ExportError, filesUnder, zipFolder } from "./zip.js";

export { ExportError };

/** What builds and dev servers write, besides `isGeneratedOutput`. Only for files git doesn't have: a committed `dist` is the user's. */
const BUILT = new Set([
  "build",
  "out",
  "coverage",
  "storybook-static",
  ".output",
  ".react-router",
  ".astro",
  ".tanstack",
  ".cache",
  ".vercel",
  ".netlify",
  ".wrangler",
]);
const INSTALLED = new Set(["node_modules", ".next", ".vite", ".turbo", SCRATCH_DIR]);
const JUNK = /^(\.DS_Store|Thumbs\.db|.*\.log|.*\.tsbuildinfo)$/;
const ENV_EXAMPLE = /^\.env(\.[\w-]+)*\.(example|sample|template|dist)$/i;
/** Settings a build may need, which can also hold a sign-in. */
const PACKAGE_SETTINGS = new Set([".npmrc", ".pnpmrc", ".yarnrc", ".yarnrc.yml"]);
const SIGN_IN = /(_auth|_password|npmAuth(Token|Ident))\w*["']?\s*[:=]\s*["']?(?!\$\{)[^\s"']/i;
const KEY_FILE = /^(credentials|client_secret.*|service[-_]?account.*|.*-adminsdk-.*)\.json$/i;

interface GitOptions {
  env?: Record<string, string>;
  input?: string;
}

function git(cwd: string, args: string[], { env, input }: GitOptions = {}): Promise<Buffer> {
  return new Promise((done, fail) => {
    const child = spawn("git", ["--no-optional-locks", ...args], { cwd, env: { ...process.env, ...env }, windowsHide: true });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => (err += d));
    child.on("error", fail);
    child.on("close", (code) => (code === 0 ? done(Buffer.concat(out)) : fail(new Error(`git ${args[0]} failed: ${err.trim()}`))));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}

const text = async (...a: Parameters<typeof git>) => (await git(...a)).toString("utf8").trim();
const paths = async (...a: Parameters<typeof git>) => (await git(...a)).toString("utf8").split("\0").filter(Boolean);

async function inTemp<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "inspa-export-"));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** Whether `file` holds passwords or keys, by its name. */
export function isSecretFile(file: string): boolean {
  const parts = file.split("/");
  const name = parts.at(-1)!;
  if (KEY_FILE.test(name)) return true;
  if (ENV_EXAMPLE.test(name) || PACKAGE_SETTINGS.has(name)) return false;
  // `.config` and `.docker` hold sign-ins in a home folder, and build settings in a project.
  return isSecretPath(parts.filter((p) => p !== ".config" && p !== ".docker").join("/"), path.resolve("/project"));
}

/** Whether `text` of the package settings file `file` (`.npmrc`) signs in to somewhere. */
export const holdsSignIn = (file: string, text: string): boolean => PACKAGE_SETTINGS.has(path.posix.basename(file)) && SIGN_IN.test(text);

/** Whether `file` may leave the computer, by its name. `app`: the app's folder inside what is exported, "" or ending in `/`. */
export function mayExport(file: string, app: string, committed: boolean): boolean {
  const parts = file.split("/");
  const name = parts.at(-1)!;
  if (parts.some((p) => INSTALLED.has(p)) || file.startsWith(`${app}${DESIGN_DIR}/`)) return false;
  if (isSecretFile(file)) return false;
  return committed || !(isGeneratedOutput(file) || parts.slice(0, -1).some((p) => BUILT.has(p)) || JUNK.test(name));
}

const readText = (abs: string) => readFile(abs, "utf8").catch(() => "");

/** Takes out of `dir` what only the content gives away: sign-ins in package settings, and links that lead outside. */
async function clean(dir: string, committed: ReadonlySet<string>): Promise<void> {
  const real = await realpath(dir);
  for (const file of await filesUnder(dir)) {
    const abs = path.join(dir, file);
    const name = path.basename(file);
    if ((await lstat(abs)).isSymbolicLink()) {
      const to = await realpath(abs).catch(() => null);
      if (!to || path.relative(real, to).startsWith("..") || path.isAbsolute(path.relative(real, to))) await unlink(abs);
    } else if (
      PACKAGE_SETTINGS.has(name)
        ? SIGN_IN.test(await readText(abs))
        : /^(AGENTS|CLAUDE)\.md$/.test(name) && !committed.has(file) && !withoutNextBlocks(await readText(abs))
    ) {
      await unlink(abs);
    }
  }
}

/** The design whose folder `root` is, as last saved. */
async function designAt(root: string): Promise<Session | undefined> {
  return (await listSessions(root).catch(() => [])).find((s) => s.design);
}

/** Whose changes a patch holds: the open design's, or the project's own in a project Inspa started, which takes changes itself. */
async function changesAt(root: string): Promise<Session | undefined> {
  const sessions = await listSessions(root).catch(() => []);
  const design = sessions.find((s) => s.design);
  if (design || !(await startedHere(root))) return design;
  // The one Inspa opens again: the last used that starts from the last commit.
  const head = await text(root, ["rev-parse", "HEAD"]);
  const when = (s: Session) => (s.activeAt && s.activeAt > s.createdAt ? s.activeAt : s.createdAt);
  return sessions
    .filter((s) => s.base === head)
    .sort((a, b) => when(a).localeCompare(when(b)))
    .pop();
}

/** A name for the export: the project's folder, and the design's name when it is one. */
async function exportName(root: string, design?: Session): Promise<string> {
  const home = design?.design ? root.slice(0, root.lastIndexOf(`${path.sep}${SCRATCH_DIR}${path.sep}worktrees${path.sep}`)) : path.resolve(root);
  return [
    path
      .basename(home)
      .replace(/[^\p{L}\p{N}._-]+/gu, "-")
      .replace(/^[-.]+|[-.]+$/g, "") || "project",
    ...(design?.design ? [design.design.slug] : []),
  ].join("-");
}

export interface ExportInfo {
  /** What a file or folder with the project in it is called. */
  name: string;
  /** Files the open design changes. */
  changed: number;
}

export async function exportInfo(root: string): Promise<ExportInfo> {
  const design = await changesAt(root);
  return { name: await exportName(root, design), changed: design ? (await changedPaths(design)).files.length : 0 };
}

/** What a project Inspa started has that it did not start with: making a design from it commits its work, and that is still its own. */
async function sinceStart(root: string, tree: string): Promise<{ base: string; tree: string; files: { file: string; status: string }[] }> {
  const base = await text(root, ["rev-list", "--max-parents=0", "HEAD"]);
  // `-z --name-status` lists a letter, then its path.
  const listed = await paths(root, ["diff-tree", "-r", "-z", "--no-renames", "--name-status", "--relative", base, tree]);
  const files = listed.flatMap((letter, i) =>
    i % 2 ? [] : [{ file: listed[i + 1]!, status: letter === "A" ? "added" : letter === "D" ? "deleted" : "changed" }],
  );
  return { base, tree, files };
}

/** The design's changed files that may leave the computer, from the top of the repo. */
async function changedPaths(design: Session): Promise<{ top: string; base: string; tree: string; files: string[] }> {
  const [{ top, prefix }, contents] = await Promise.all([repoPaths(design.root), designContents(design)]);
  const { base, tree, files } = design.design ? contents : await sinceStart(design.root, contents.tree);
  const keep: string[] = [];
  for (const { file, status } of files) {
    const at = `${prefix}${file}`;
    if (!mayExport(at, prefix, status !== "added")) continue;
    if (PACKAGE_SETTINGS.has(path.basename(file)) && status !== "deleted" && SIGN_IN.test(await text(top, ["cat-file", "blob", `${tree}:${at}`]))) continue;
    keep.push(at);
  }
  return { top, base, tree, files: keep };
}

/** The open design's changes, or those of a project Inspa started, for `git apply` in the user's own folder. */
export async function exportPatch(root: string): Promise<{ name: string; patch: Buffer }> {
  const design = await changesAt(root);
  const changes = design && (await changedPaths(design));
  if (!changes?.files.length) throw new ExportError("There are no changes to save yet.");
  const { top, base, tree, files } = changes;
  // Spelled out, as the user's git settings can change each of these. `--` and literal: a route file may be called `[id].tsx`.
  const patch = await git(top, [
    "--literal-pathspecs",
    ...["diff", "--binary", "--full-index", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"],
    ...[base, tree, "--", ...files],
  ]);
  return { name: `${await exportName(root, design)}.patch`, patch };
}

/** The part of the repo that is the project: the app's folder, or the whole repo when the app is a package of a workspace. */
function projectIn(top: string, prefix: string): string {
  const shared = ["pnpm-workspace.yaml", "pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lock", "bun.lockb"];
  return prefix && shared.some((f) => existsSync(path.join(top, f))) ? "" : prefix;
}

/** Writes the project's code into the empty folder `dest`. */
async function writeCode(root: string, dest: string): Promise<void> {
  const design = await designAt(root);
  if (design) return writeTree(design, dest);
  const repo = await repoPaths(root).catch(() => undefined);
  if (!repo)
    return inTemp(async (dir) => {
      // Not in git: an empty repository beside it, so the project's own .gitignore still counts.
      await git(dir, ["init", "--quiet", "--bare", "."]);
      await copyFiles(root, "", dest, { GIT_DIR: dir, GIT_WORK_TREE: path.resolve(root) });
    });
  const from = projectIn(repo.top, repo.prefix);
  await copyFiles(path.join(repo.top, from), repo.prefix.slice(from.length), dest);
}

/** The user's folder as it is: what git has, and new files it does not ignore. */
async function copyFiles(from: string, app: string, dest: string, env?: Record<string, string>): Promise<void> {
  const list = (...args: string[]) => paths(from, ["ls-files", "-z", ...args], env ? { env } : {});
  const committed = new Set(await list("--cached"));
  const made = new Set<string>();
  // Without a build, a folder called `dist` is where a plain HTML project keeps its pages.
  const builds = /"build"\s*:/.test(await readText(path.join(from, app, "package.json")));
  for (const file of new Set([...committed, ...(await list("--others", "--exclude-standard"))])) {
    if (file.endsWith("/") || !mayExport(file, app, committed.has(file) || !builds)) continue;
    const [src, to] = [path.join(from, file), path.join(dest, file)];
    const info = await lstat(src).catch(() => undefined);
    if (!info || !(info.isFile() || info.isSymbolicLink())) continue;
    const folder = path.dirname(to);
    if (!made.has(folder)) await mkdir(folder, { recursive: true });
    made.add(folder);
    if (info.isSymbolicLink()) await symlink(await readlink(src), to);
    else await copyFile(src, to);
  }
  await clean(dest, committed);
}

/** The design's current step, written by git itself, so line endings and large files come out as in a checkout. */
async function writeTree(design: Session, dest: string): Promise<void> {
  const { top, prefix } = await repoPaths(design.root);
  const from = projectIn(top, prefix);
  const { tree } = await designContents(design);
  await inTemp(async (dir) => {
    const env = { GIT_INDEX_FILE: path.join(dir, "index") };
    await git(top, ["read-tree", from ? `${tree}:${from.slice(0, -1)}` : tree], { env });
    const committed = new Set(
      await paths(top, ["ls-tree", "-r", "-z", "--full-tree", "--name-only", from ? `${design.base}:${from.slice(0, -1)}` : design.base]),
    );
    const app = prefix.slice(from.length);
    const files = (await paths(top, ["ls-files", "-z"], { env })).filter((f) => mayExport(f, app, committed.has(f)));
    await git(top, ["checkout-index", "-f", "-z", "--stdin", `--prefix=${dest.split(path.sep).join("/")}/`], {
      env,
      input: files.map((f) => `${f}\0`).join(""),
    });
    await clean(dest, committed);
  });
}

/** The first of `name`, `name-2`, `name-3`… that is free in `folder`. */
export function freeName(folder: string, name: string): string {
  const { name: stem, ext } = path.parse(name);
  let out = path.join(folder, name);
  for (let n = 2; existsSync(out); n++) out = path.join(folder, `${stem}-${n}${ext}`);
  return out;
}

async function notEmpty(dir: string): Promise<void> {
  if (!(await readdir(dir)).length) throw new ExportError("There is no code in this project to save.");
}

/** The project's code in a new folder inside `into`, which it makes when it isn't there. The new folder's path. */
export async function exportFolder(root: string, into: string): Promise<string> {
  const { name } = await exportInfo(root);
  const project = await repoPaths(root).then(
    (r) => r.top,
    () => path.resolve(root),
  );
  const inside = path.relative(await realpath(project), await realpath(into).catch(() => path.resolve(into)));
  if (!inside.startsWith("..") && !path.isAbsolute(inside)) throw new ExportError("That folder is inside this project. Pick one outside it.");
  await mkdir(into, { recursive: true }).catch(() => {
    throw new ExportError("Inspa can't make a folder there. Pick another place.");
  });
  const dest = freeName(into, name);
  try {
    await mkdir(dest);
    await writeCode(root, dest);
    await notEmpty(dest);
  } catch (e) {
    await rm(dest, { recursive: true, force: true }).catch(() => undefined);
    const { code } = e as NodeJS.ErrnoException;
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") throw new ExportError("Inspa isn't allowed to write there. Pick another folder.");
    if (code === "ENOSPC") throw new ExportError("There isn't enough room on that disk.");
    throw e;
  }
  return dest;
}

/** `write` fills a folder; `use` gets it as a zip with one folder called `name` in it. Both are gone afterwards. */
export async function zipOf<T>(name: string, write: (dir: string) => Promise<unknown>, use: (file: string) => Promise<T>): Promise<T> {
  return inTemp(async (dir) => {
    const inside = path.join(dir, "inside");
    await mkdir(inside);
    await write(inside);
    const file = path.join(dir, "out.zip");
    await zipFolder(inside, name, file);
    return use(file);
  });
}

/** The project's code as a zip. `use` gets the file, which is gone afterwards. */
export async function exportZip<T>(root: string, use: (file: string, name: string) => Promise<T>): Promise<T> {
  const { name } = await exportInfo(root);
  const write = async (code: string) => {
    await writeCode(root, code);
    await notEmpty(code);
  };
  return zipOf(name, write, (file) => use(file, `${name}.zip`));
}
