/**
 * What belongs to a design: the one rule for what goes out of Inspa (a pull request, an export) and what is counted.
 *
 *   const { steps, files, tree } = await designContents(session);
 *
 * In it: changes to the app that are still there. Not in it: changes that were undone, prototypes and the rest of
 * Inspa's own folder (`inspa/`), and what the dev server writes into a project by itself. An app's own build may write
 * any file, so one that changed only while a prototype was made is left out too: a prototype is written in `inspa/`.
 * Reads only.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { stepsInApp } from "@inspa/protocol";
import { DESIGN_DIR } from "../design-workspace.js";
import { repoPaths } from "../edit/git.js";
import { changedFiles, checkpointTree, type Session } from "./session.js";

export interface AppFile {
  /** Relative to the app's folder. */
  file: string;
  status: "added" | "changed" | "deleted";
}

export interface DesignContents {
  /** The numbers of the steps that are still in the app, in order. */
  steps: number[];
  /** The app's files that differ from what the design started from. */
  files: AppFile[];
  /** Git tree of what the design started from. */
  base: string;
  /** Git tree of the design: `base` with only `files` changed. */
  tree: string;
  /** App files that changed only while prototypes were made: put back in `tree`. */
  notOurs: ReadonlySet<string>;
}

function git(cwd: string, args: string[], env?: Record<string, string>, input?: string): Promise<string> {
  return new Promise((done, fail) => {
    const child = spawn("git", args, { cwd, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (d: Buffer) => out.push(d));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", fail);
    child.on("close", (code) => (code === 0 ? done(Buffer.concat(out).toString()) : fail(new Error(`git ${args[0]} failed: ${err.trim()}`))));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? "");
  });
}

/** Files a dev server writes by itself. `next dev` keeps its own block in AGENTS.md and settings in tsconfig.json; anything else in those is someone's work. */
const DEV_SERVER_FILE = /(^|\/)(next-env\.d\.ts|AGENTS\.md|CLAUDE\.md|tsconfig\.json|routeTree\.gen\.ts)$/;

/** AGENTS.md or CLAUDE.md without what `next dev` put there; empty when it wrote all of it. */
export const withoutNextBlocks = (text: string) =>
  text
    .replace(/<!-- (BEGIN:nextjs-[\w-]+|NEXT-AGENTS-MD-START) -->[\s\S]*?<!-- (END:nextjs-[\w-]+|NEXT-AGENTS-MD-END) -->/g, "")
    .replace(/^@AGENTS\.md[ \t]*$/m, "")
    .replace(/\s+/g, " ")
    .trim();

/** A tsconfig.json without what `next dev` sets in it, or undefined when it can't be read. */
function withoutNextSettings(text: string): string | undefined {
  try {
    const { include: _i, exclude: _e, compilerOptions, ...rest } = JSON.parse(text) as Record<string, unknown>;
    const { paths, baseUrl, types, typeRoots, rootDir, jsxImportSource } = (compilerOptions ?? {}) as Record<string, unknown>;
    return JSON.stringify([rest, paths, baseUrl, types, typeRoots, rootDir, jsxImportSource]);
  } catch {
    return undefined;
  }
}

function devServerWrote(file: string, before: string, after: string, isNext: boolean, routesMoved: boolean): boolean {
  const name = path.posix.basename(file);
  if (name === "next-env.d.ts") return true;
  // The router's list of pages: a design that adds or removes a page needs it.
  if (name === "routeTree.gen.ts") return !routesMoved;
  if (name === "tsconfig.json") {
    const was = isNext && before ? withoutNextSettings(before) : undefined;
    return was !== undefined && was === withoutNextSettings(after);
  }
  return withoutNextBlocks(before) === withoutNextBlocks(after);
}

const cache = new Map<string, { tree: string; files: AppFile[] }>();

/** `tree` with everything that is not the app's, and `notOurs`, put back as it is in `base`; and the app's files that still differ. */
export async function appTree(root: string, base: string, tree: string, notOurs: ReadonlySet<string> = new Set()): Promise<{ tree: string; files: AppFile[] }> {
  if (base === tree) return { tree, files: [] };
  const { top, prefix } = await repoPaths(root);
  const key = `${top}\0${prefix}\0${base}\0${tree}\0${[...notOurs].sort().join("\0")}`;
  const known = cache.get(key);
  if (known) return known;
  const raw = (await git(top, ["diff-tree", "-r", "-z", "--no-renames", "--raw", "--no-abbrev", base, tree])).split("\0");
  const changed: Array<{ path: string; file: string; mode: string; sha: string; now: string; status: string }> = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [mode = "", , sha = "", now = "", status = ""] = raw[i]!.replace(/^:/, "").split(" ");
    const at = raw[i + 1]!;
    if (at.startsWith(prefix)) changed.push({ path: at, file: at.slice(prefix.length), mode, sha, now, status: status.charAt(0) });
  }
  const text = (sha: string) => (/^0+$/.test(sha) ? "" : git(top, ["cat-file", "blob", sha]));
  const isNext = changed.some((c) => c.file.endsWith("tsconfig.json"))
    ? !!(await git(top, ["ls-tree", "-r", "--name-only", tree, "--", prefix || "."])).match(/(^|\/)next(-env\.d|\.config)\.\w+$/m)
    : false;
  const routesMoved = changed.some((c) => c.status !== "M" && /(^|\/)routes\//.test(c.file));
  const files: AppFile[] = [];
  const leave: typeof changed = [];
  for (const c of changed) {
    const out =
      c.file.startsWith(`${DESIGN_DIR}/`) ||
      notOurs.has(c.file) ||
      (DEV_SERVER_FILE.test(c.file) && devServerWrote(c.file, await text(c.sha), await text(c.now), isNext, routesMoved));
    if (out) leave.push(c);
    else files.push({ file: c.file, status: c.status === "A" ? "added" : c.status === "D" ? "deleted" : "changed" });
  }
  const answer = { tree: leave.length ? await withEntries(top, tree, leave) : tree, files };
  if (cache.size > 500) cache.clear();
  cache.set(key, answer);
  return answer;
}

/** `tree` with each path as given; mode 000000 removes it. The user's index and files are never used. */
export async function withEntries(top: string, tree: string, entries: ReadonlyArray<{ path: string; mode: string; sha: string }>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "inspa-tree-"));
  const env = { GIT_INDEX_FILE: path.join(dir, "index") };
  try {
    await git(top, ["read-tree", tree], env);
    // Removals first: a file may take the place of a folder.
    const order = [...entries].sort((a, b) => Number(/^0+$/.test(b.mode)) - Number(/^0+$/.test(a.mode)));
    await git(top, ["update-index", "-z", "--index-info"], env, order.map((e) => `${/^0+$/.test(e.mode) ? "0" : e.mode} ${e.sha}\t${e.path}\0`).join(""));
    return (await git(top, ["write-tree"], env)).trim();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** What belongs to the design at its current step. `also`: files outside the app whose steps count too (a prototype sent as a page). */
export async function designContents(s: Session, also: (file: string) => boolean = () => false): Promise<DesignContents> {
  const base = await checkpointTree(s, 0);
  const ours = new Set<string>();
  const notOurs = new Set<string>();
  const steps = await Promise.all(
    s.checkpoints.slice(0, s.cur + 1).map(async (c, n) => {
      const files = n ? await changedFiles(s, n - 1, n) : [];
      const inDesignDir = files.filter((f) => f.startsWith(`${DESIGN_DIR}/`));
      const made = c.component === "Prototype" && inDesignDir.length > 0;
      if (made || !c.reverts) for (const f of files) (made ? notOurs : ours).add(f);
      return { n, files: made ? inDesignDir : files, ...(c.reverts ? { reverts: c.reverts } : {}) };
    }),
  );
  for (const f of ours) notOurs.delete(f);
  const { tree, files } = await appTree(s.root, base, await checkpointTree(s, s.cur), notOurs);
  const kept = new Set(files.map((f) => f.file));
  return { steps: stepsInApp(steps, s.cur, (f) => kept.has(f) || also(f)), files, base, tree, notOurs };
}
