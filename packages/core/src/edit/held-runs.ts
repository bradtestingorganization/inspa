/**
 * Held runs (#142, Ask first): a step that needs approval is kept off the session on its own ref,
 * `refs/inspa/runs/<id>`, and the files go back to how they were. Approve writes it back to the files (the caller
 * then records the step); reject drops the ref. HEAD, the index and the branches are never touched.
 *
 * The ref is two commits on top of HEAD: `<ref>^` holds the step's files as they were before it, `<ref>` as the
 * step left them, with what the run was (`HeldRunInfo`) as JSON in its message. Approve refuses when a file is no
 * longer as it was before the step (someone changed it since), so nothing is written over.
 */
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { writeFileAtomic } from "../atomic-write.js";
import type { AskFirstReason } from "../guardrails/ask-first.js";
import type { SharedPart } from "../guardrails/shared-parts.js";
import { isGeneratedOutput, repoPaths } from "./git.js";

export const RUN_REF_PREFIX = "refs/inspa/runs/";
const SUBJECT = "inspa: held run";
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const IDENTITY = { GIT_AUTHOR_NAME: "Inspa", GIT_AUTHOR_EMAIL: "inspa@localhost", GIT_COMMITTER_NAME: "Inspa", GIT_COMMITTER_EMAIL: "inspa@localhost" };

/** What a held run was, kept in its commit. */
export interface HeldRunInfo {
  /** The run (edit job) id; the ref is `refs/inspa/runs/<id>`. */
  id: string;
  /** When it was held (ISO). */
  at: string;
  prompt: string;
  reasons: AskFirstReason[];
  /** Root-relative files the step changed. */
  files: string[];
  /** Locked elements it changed. */
  locked?: string[];
  /** Packages it added. */
  dependencies?: string[];
  /** Shared parts it changes everywhere. */
  shared?: SharedPart[];
  onlyHere?: boolean;
  summary?: string;
  /** What the caller records as the session step once it is approved (opaque here). */
  step?: Record<string, unknown>;
}

export class HeldRunError extends Error {
  constructor(
    readonly reason: "not-found" | "conflict" | "invalid-request",
    message: string,
    /** For `conflict`: the files changed since the run was held. */
    readonly files: string[] = [],
  ) {
    super(message);
    this.name = "HeldRunError";
  }
}

function git(
  cwd: string,
  args: string[],
  opts: { env?: Record<string, string>; input?: string | Buffer; ok?: number[] } = {},
): Promise<{ code: number; out: Buffer; err: string }> {
  return new Promise((done, fail) => {
    const child = spawn("git", ["-c", "core.quotepath=off", "-c", "core.splitIndex=false", ...args], {
      cwd,
      env: { ...process.env, ...opts.env },
      stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (d: Buffer) => out.push(d));
    child.stderr?.on("data", (d: Buffer) => err.push(d));
    child.on("error", (e) => fail(new Error(`Could not run git: ${e.message}`)));
    child.on("close", (code) => {
      const res = { code: code ?? -1, out: Buffer.concat(out), err: Buffer.concat(err).toString().trim() };
      if ((opts.ok ?? [0]).includes(res.code)) done(res);
      else fail(new Error(`git ${args[0]} failed: ${res.err}`));
    });
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(opts.input);
    }
  });
}

const text = async (cwd: string, args: string[], opts?: Parameters<typeof git>[2]) => (await git(cwd, args, opts)).out.toString().trim();

function refOf(id: string): string {
  if (!ID_RE.test(id)) throw new HeldRunError("invalid-request", `Not a run id: ${JSON.stringify(id)}`);
  return `${RUN_REF_PREFIX}${id}`;
}

async function head(top: string): Promise<string | undefined> {
  const r = await git(top, ["rev-parse", "--verify", "-q", "HEAD^{commit}"], { ok: [0, 1] });
  return r.code === 0 ? r.out.toString().trim() : undefined;
}

/** The tree of `base` (a commit or tree; none = empty) with `paths` (top-relative) as they are on disk now. */
async function treeWith(top: string, base: string | undefined, paths: readonly string[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "inspa-held-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    await git(top, base ? ["read-tree", base] : ["read-tree", "--empty"], { env });
    // update-index takes git-ignored files too (prototypes, proposals) and drops the ones that are gone.
    if (paths.length) await git(top, ["update-index", "--add", "--remove", "-z", "--stdin"], { env, input: paths.join("\0") + "\0" });
    return await text(top, ["write-tree"], { env });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface Change {
  path: string;
  status: string;
  mode: string;
  sha: string;
}

async function changes(top: string, a: string, b: string): Promise<Change[]> {
  const raw = (await git(top, ["diff-tree", "-r", "-z", "--no-renames", "--raw", "--no-abbrev", a, b])).out.toString();
  const parts = raw.split("\0");
  const out: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, mode = "", , sha = "", status = ""] = (parts[i] ?? "").split(" ");
    const path = parts[i + 1];
    if (status && path) out.push({ path, status: status.charAt(0), mode, sha });
  }
  return out;
}

/** Write `todo` (from {@link changes} into `to`) to disk as `to` has them; deletions remove the file. */
async function writeChanges(top: string, root: string, todo: readonly Change[]): Promise<void> {
  const rootAbs = resolve(root);
  for (const c of todo) {
    const abs = join(top, c.path);
    if (c.status === "D") {
      await rm(abs, { force: true });
      for (let d = dirname(abs); resolve(d).startsWith(rootAbs) && resolve(d) !== rootAbs; d = dirname(d)) {
        try {
          await rmdir(d);
        } catch {
          break;
        }
      }
      continue;
    }
    const content = (await git(top, ["cat-file", "--filters", `--path=${c.path}`, c.sha])).out;
    await mkdir(dirname(abs), { recursive: true });
    await writeFileAtomic(abs, content, undefined, c.mode === "100755" ? 0o755 : undefined);
  }
}

function infoOf(message: string): HeldRunInfo | undefined {
  if (!message.startsWith(SUBJECT)) return undefined;
  const body = message.slice(message.indexOf("\n\n") + 2);
  try {
    const info = JSON.parse(body) as HeldRunInfo;
    return info && typeof info.id === "string" && Array.isArray(info.files) ? info : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Hold the step that changed `files` (root-relative): keep them as they are now on `refs/inspa/runs/<info.id>`,
 * then call `revert`, which must put each file back as it was before the step and return the ones it could not.
 * Any it could not are written back as the step left them, and this throws: the step is then not held.
 */
export async function holdRun(root: string, info: HeldRunInfo, revert: () => Promise<string[]>): Promise<string> {
  const ref = refOf(info.id);
  const { top, prefix } = await repoPaths(root);
  const paths = info.files.map((f) => `${prefix}${f}`);
  const parent = await head(top);
  const after = await treeWith(top, parent, paths);
  const kept = await revert();
  if (kept.length) {
    // Put the step back whole, so the files are not left half-way.
    const back = await treeWith(top, parent, paths);
    await writeChanges(top, root, await changes(top, back, after));
    throw new Error(`Could not put back ${kept.join(", ")}`);
  }
  const before = await treeWith(top, parent, paths);
  const base = await text(top, ["commit-tree", before, ...(parent ? ["-p", parent] : [])], { env: IDENTITY, input: `inspa: before held run ${info.id}\n` });
  const held = await text(top, ["commit-tree", after, "-p", base], { env: IDENTITY, input: `${SUBJECT} ${info.id}\n\n${JSON.stringify(info)}\n` });
  await git(top, ["update-ref", ref, held]);
  return ref;
}

/** Top-relative paths a `git diff` patch touches (`diff --git a/x b/x` headers). */
function patchPaths(patch: Buffer): string[] {
  const out = new Set<string>();
  for (const m of patch.toString("utf8").matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)) out.add(m[2]!);
  return [...out];
}

/**
 * Hold a change that is not on disk yet (#239: a picked option, a kept component preview): `patch` (a `git diff
 * --binary` of this repo, top-relative paths, as `variantPatch` makes it) is applied with `--3way` onto the files as
 * they are now, and the result is kept on `refs/inspa/runs/<info.id>` like {@link holdRun}'s. The files, HEAD and the
 * index are not touched. Throws `conflict` (with the files) when the patch does not apply, and holds nothing.
 * Returns the ref and the root-relative files the held step changes.
 */
export async function holdPatch(root: string, info: Omit<HeldRunInfo, "files">, patch: Buffer): Promise<{ ref: string; files: string[] }> {
  const ref = refOf(info.id);
  if (!patch.length) throw new Error("Nothing to hold: the change has no files.");
  const { top, prefix } = await repoPaths(root);
  const parent = await head(top);
  const before = await treeWith(top, parent, patchPaths(patch));
  const dir = await mkdtemp(join(tmpdir(), "inspa-held-"));
  let after: string;
  try {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    await git(top, ["read-tree", before], { env });
    const res = await git(top, ["apply", "--cached", "--3way", "-"], { env, input: patch, ok: [0, 1] });
    if (res.code !== 0) {
      const raw = (await git(top, ["ls-files", "-u", "-z"], { env })).out.toString();
      const unmerged = [
        ...new Set(
          raw
            .split("\0")
            .filter(Boolean)
            .map((l) => l.slice(l.indexOf("\t") + 1)),
        ),
      ];
      const files = (unmerged.length ? unmerged : patchPaths(patch)).map((p) => p.slice(prefix.length)).sort();
      throw new HeldRunError("conflict", `Can't apply it: ${files.join(", ")} changed since it was made, in the same places.`, files);
    }
    after = await text(top, ["write-tree"], { env });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const files = (await changes(top, before, after))
    .map((c) => c.path)
    .filter((p) => p.startsWith(prefix))
    .map((p) => p.slice(prefix.length))
    .sort();
  if (!files.length) throw new Error("Nothing to hold: the change is already in the files.");
  const full: HeldRunInfo = { ...info, files };
  const base = await text(top, ["commit-tree", before, ...(parent ? ["-p", parent] : [])], { env: IDENTITY, input: `inspa: before held run ${info.id}\n` });
  const held = await text(top, ["commit-tree", after, "-p", base], { env: IDENTITY, input: `${SUBJECT} ${info.id}\n\n${JSON.stringify(full)}\n` });
  await git(top, ["update-ref", ref, held]);
  return { ref, files };
}

/** The held runs of `root`'s repo, oldest first. */
export async function listHeldRuns(root: string): Promise<HeldRunInfo[]> {
  const { top } = await repoPaths(root);
  const refs = (await text(top, ["for-each-ref", "--format=%(objectname)", RUN_REF_PREFIX])).split("\n").filter(Boolean);
  const out: HeldRunInfo[] = [];
  for (const sha of refs) {
    const info = infoOf(await text(top, ["log", "-1", "--format=%B", sha]).catch(() => ""));
    if (info) out.push(info);
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

async function heldCommit(top: string, id: string): Promise<{ ref: string; sha: string; info: HeldRunInfo }> {
  const ref = refOf(id);
  const r = await git(top, ["rev-parse", "--verify", "-q", `${ref}^{commit}`], { ok: [0, 1] });
  const sha = r.out.toString().trim();
  const info = r.code === 0 ? infoOf(await text(top, ["log", "-1", "--format=%B", sha])) : undefined;
  if (!info) throw new HeldRunError("not-found", `No run ${id} is waiting for approval`);
  return { ref, sha, info };
}

/** One held run, or throws `not-found`. */
export async function readHeldRun(root: string, id: string): Promise<HeldRunInfo> {
  return (await heldCommit((await repoPaths(root)).top, id)).info;
}

/**
 * Approve: write the held step back to the files and drop its ref. Throws `conflict` (nothing written) when one of
 * its files is no longer as it was before the step. The caller records the session step from `info.step`.
 * Dev-server and build output (`.next/`, `dist/`, `node_modules/`…, #1715) is neither checked nor written: a run held
 * before those were left out of an edit's files can carry a log that has moved on since, and must still land.
 */
export async function landHeldRun(root: string, id: string): Promise<{ info: HeldRunInfo; files: string[] }> {
  const { top, prefix } = await repoPaths(root);
  const { ref, sha, info } = await heldCommit(top, id);
  const base = `${sha}^`;
  const todo = (await changes(top, base, sha)).filter((c) => c.path.startsWith(prefix) && !isGeneratedOutput(c.path.slice(prefix.length)));
  const now = await treeWith(
    top,
    base,
    todo.map((c) => c.path),
  );
  const moved = (await changes(top, base, now)).map((c) => c.path.slice(prefix.length));
  if (moved.length)
    throw new HeldRunError("conflict", `Changed since the run was held: ${moved.join(", ")}. Reject it, or put the files back first.`, moved.sort());
  await writeChanges(top, root, todo);
  await git(top, ["update-ref", "-d", ref, sha]);
  return { info, files: todo.map((c) => c.path.slice(prefix.length)).sort() };
}

/** Reject: drop the held step. The files are not touched (they are already as they were before it). */
export async function dropHeldRun(root: string, id: string): Promise<HeldRunInfo> {
  const { top } = await repoPaths(root);
  const { ref, sha, info } = await heldCommit(top, id);
  await git(top, ["update-ref", "-d", ref, sha]);
  return info;
}
