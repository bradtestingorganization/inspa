/**
 * Per-file unified diffs for an edit job (#127), so the designer can see exactly
 * what the agent changed. Before the agent runs we keep the content of files that
 * are already dirty (their pre-edit state isn't in git); clean files' pre-edit
 * state is `HEAD`. After the run, each changed file is diffed with
 * `git diff --no-index`, so there is no diff library to maintain.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { repoPaths, type TreeSnapshot } from "./git.js";

const exec = promisify(execFile);

/** Files bigger than this aren't kept or diffed (they're almost never hand-edited source). */
export const MAX_DIFF_FILE_BYTES = 512 * 1024;
/** A single file's diff text is cut at this many characters (`truncated: true`). */
export const MAX_DIFF_CHARS = 64 * 1024;
/** At most this many files get a diff; the rest are listed without one. */
export const MAX_DIFF_FILES = 20;

export interface FileDiff {
  /** Root-relative path, forward slashes (same as `files`). */
  file: string;
  status: "added" | "modified" | "deleted";
  /** Unified diff hunks (from the first `@@` line), empty for binary or too-large files. */
  diff: string;
  /** Lines added / removed. */
  added: number;
  removed: number;
  /** First changed line in the new file (1-based), for a `path:line` label. */
  line?: number;
  binary?: boolean;
  /** The file was too large to diff, or the diff was cut at `MAX_DIFF_CHARS`. */
  truncated?: boolean;
}

/** Pre-edit content of dirty files: path → content, null when missing, `"too-big"` when not kept. */
export type DiffBaseline = Map<string, Buffer | null | "too-big">;

async function readIfSmall(abs: string): Promise<Buffer | null> {
  try {
    const s = await stat(abs);
    if (!s.isFile() || s.size > MAX_DIFF_FILE_BYTES) return null;
    return await readFile(abs);
  } catch {
    return null;
  }
}

/** Keep the current content of every dirty file in `snapshot` (its pre-edit state). */
export async function captureBaseline(root: string, snapshot: TreeSnapshot): Promise<DiffBaseline> {
  const base: DiffBaseline = new Map();
  for (const [rel, sig] of snapshot) {
    // A file staged/unstaged as deleted has no working copy to keep.
    base.set(rel, sig.endsWith(":missing") ? null : ((await readIfSmall(join(root, rel))) ?? "too-big"));
  }
  return base;
}

/**
 * {@link DiffBaseline} of `files` (root-relative) as they are in `HEAD`, for a tree that was clean
 * before the edit: lets {@link fileDiffs} and {@link fileContents} share one `git show` per file.
 */
export async function headBaseline(root: string, files: string[]): Promise<DiffBaseline> {
  const base: DiffBaseline = new Map();
  for (const file of files) base.set(file, await headContent(root, file));
  return base;
}

/** `HEAD:<path>` content for a clean file, or null when it isn't in HEAD. */
async function headContent(root: string, rel: string): Promise<Buffer | null | "too-big"> {
  try {
    const { prefix } = await repoPaths(root);
    const { stdout } = await exec("git", ["show", `HEAD:${prefix}${rel}`], {
      cwd: root,
      encoding: "buffer",
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout.length > MAX_DIFF_FILE_BYTES ? "too-big" : stdout;
  } catch {
    return null;
  }
}

function fileExists(abs: string): Promise<boolean> {
  return stat(abs).then(
    (s) => s.isFile(),
    () => false,
  );
}

/** Count +/- lines and find the first new-side changed line of a hunks-only diff. */
export function summarizeHunks(hunks: string): { added: number; removed: number; line?: number } {
  let added = 0;
  let removed = 0;
  let line: number | undefined;
  let next = 0; // new-side line number of the next line
  for (const l of hunks.split("\n")) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (h) {
      next = Number(h[1]);
      continue;
    }
    if (l.startsWith("+")) {
      added++;
      line ??= next;
      next++;
    } else if (l.startsWith("-")) {
      removed++;
      line ??= Math.max(1, next);
    } else if (l.startsWith(" ")) next++;
  }
  return line === undefined ? { added, removed } : { added, removed, line };
}

/** Diff two blobs with `git diff --no-index`; returns the hunks, or null for binary. */
async function gitDiff(dir: string, before: Buffer, after: Buffer): Promise<string | null> {
  const a = join(dir, "a");
  const b = join(dir, "b");
  await writeFile(a, before);
  await writeFile(b, after);
  let out: string;
  try {
    out = (
      await exec("git", ["diff", "--no-index", "--no-color", "--no-ext-diff", "-U3", "--", a, b], {
        cwd: dir,
        maxBuffer: 16 * 1024 * 1024,
      })
    ).stdout;
  } catch (err) {
    // Exit code 1 means "differences found"; anything else is a real failure.
    const e = err as { code?: number; stdout?: string };
    if (e.code !== 1 || typeof e.stdout !== "string") throw err;
    out = e.stdout;
  }
  const start = out.search(/^@@ /m);
  if (start < 0) return /^Binary files /m.test(out) ? null : "";
  return out.slice(start).replace(/\n$/, "");
}

/**
 * One file's {@link FileDiff} from its before/after content (null = missing,
 * `"too-big"` = not diffed). `dir` is a scratch directory for `git diff --no-index`.
 */
export async function buildFileDiff(
  dir: string,
  file: string,
  before: Buffer | null | "too-big",
  after: Buffer | null | "too-big",
): Promise<FileDiff> {
  const status: FileDiff["status"] = after === null ? "deleted" : before === null ? "added" : "modified";
  if (before === "too-big" || after === "too-big") return { file, status, diff: "", added: 0, removed: 0, truncated: true };
  const hunks = await gitDiff(dir, before ?? Buffer.alloc(0), after ?? Buffer.alloc(0));
  if (hunks === null) return { file, status, diff: "", added: 0, removed: 0, binary: true };
  const stats = summarizeHunks(hunks);
  const truncated = hunks.length > MAX_DIFF_CHARS;
  return {
    file,
    status,
    diff: truncated ? hunks.slice(0, hunks.lastIndexOf("\n", MAX_DIFF_CHARS) + 1 || MAX_DIFF_CHARS) : hunks,
    ...stats,
    ...(truncated ? { truncated } : {}),
  };
}

/**
 * Diff each of `files` (root-relative) against its pre-edit state: the `baseline`
 * content for files that were dirty before the edit, else `HEAD`.
 */
export async function fileDiffs(root: string, files: string[], baseline: DiffBaseline): Promise<FileDiff[]> {
  const dir = await mkdtemp(join(tmpdir(), "inspa-diff-"));
  try {
    const out: FileDiff[] = [];
    for (const file of files.slice(0, MAX_DIFF_FILES)) {
      const abs = join(root, file);
      const before = baseline.has(file) ? baseline.get(file)! : await headContent(root, file);
      const existsAfter = await fileExists(abs);
      const after = existsAfter ? ((await readIfSmall(abs)) ?? "too-big") : null;
      out.push(await buildFileDiff(dir, file, before, after));
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Pre- and post-edit text of `files` (root-relative), for the off-system check (#117).
 * Files that are binary-sized, unreadable or deleted afterwards are left out of `after`;
 * files that didn't exist before are left out of `before` (every line counts as added).
 */
export async function fileContents(
  root: string,
  files: string[],
  baseline: DiffBaseline,
): Promise<{ before: Record<string, string>; after: Record<string, string> }> {
  const before: Record<string, string> = {};
  const after: Record<string, string> = {};
  for (const file of files) {
    const now = await readIfSmall(join(root, file));
    if (!now) continue;
    const was = baseline.has(file) ? baseline.get(file)! : await headContent(root, file);
    if (was === "too-big") continue;
    after[file] = now.toString("utf8");
    if (was) before[file] = was.toString("utf8");
  }
  return { before, after };
}
