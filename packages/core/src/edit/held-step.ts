/**
 * RN-10 (#443, master doc › Canvas screens › E11 Runs › RN-10): a failed edit's step is held back. What the agent wrote
 * is kept as a commit on `refs/inspa/held-steps/<jobId>` (on top of HEAD, the last good step) and the files are put
 * back, so the session never moves onto broken code. The run scheduler keeps its held steps on the same refs
 * (`heldStepRef` in agent/scheduler.ts; this module does not import the scheduler, so the edit path stays free of it).
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoPaths } from "./git.js";

/** Where held steps are kept; the scheduler's `heldStepRef` uses the same prefix. */
export const HELD_STEP_PREFIX = "refs/inspa/held-steps/";
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const IDENTITY = { GIT_AUTHOR_NAME: "Inspa", GIT_AUTHOR_EMAIL: "inspa@localhost", GIT_COMMITTER_NAME: "Inspa", GIT_COMMITTER_EMAIL: "inspa@localhost" };

/** The ref a held step of run (edit job) `id` is kept on. */
export function heldEditStepRef(id: string): string {
  if (!ID_RE.test(id) || id.includes("..")) throw new Error(`Not a run id: ${JSON.stringify(id)}`);
  return `${HELD_STEP_PREFIX}${id}`;
}

function git(
  cwd: string,
  args: string[],
  opts: { env?: Record<string, string>; input?: string | Buffer; ok?: number[]; raw?: boolean } = {},
): Promise<{ code: number; out: string }> {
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
      const text = Buffer.concat(out).toString();
      const res = { code: code ?? -1, out: opts.raw ? text : text.trim() };
      if ((opts.ok ?? [0]).includes(res.code)) done(res);
      else fail(new Error(`git ${args[0]} failed: ${Buffer.concat(err).toString().trim()}`));
    });
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(opts.input);
    }
  });
}

/**
 * Keep `texts` (root-relative file → the text the failed step left, `null`: it deleted the file) as a commit on top of
 * HEAD, on {@link heldEditStepRef}`(id)`. Returns the ref. Throws when git can't (no HEAD, not a repo): then nothing
 * is held, and the caller says so.
 */
export async function holdEditStep(root: string, id: string, texts: ReadonlyMap<string, string | null>): Promise<string> {
  const ref = heldEditStepRef(id);
  const { top, prefix } = await repoPaths(root);
  const head = (await git(top, ["rev-parse", "--verify", "-q", "HEAD^{commit}"])).out;
  const dir = await mkdtemp(join(tmpdir(), "inspa-held-step-"));
  const env = { GIT_INDEX_FILE: join(dir, "index") };
  try {
    await git(top, ["read-tree", head], { env });
    for (const [file, text] of [...texts].sort(([a], [b]) => a.localeCompare(b))) {
      const path = prefix + file;
      if (text === null) {
        await git(top, ["update-index", "--force-remove", "--", path], { env });
        continue;
      }
      const blob = (await git(top, ["hash-object", "-w", "--stdin"], { input: text })).out;
      await git(top, ["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], { env });
    }
    const tree = (await git(top, ["write-tree"], { env })).out;
    const sha = (await git(top, ["commit-tree", tree, "-p", head], { env: IDENTITY, input: `inspa run ${id}: step 1 held back, it failed\n` })).out;
    await git(top, ["update-ref", ref, sha]);
    return ref;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The held step's commit, or undefined when none is kept for `id`. */
export async function readHeldEditStep(root: string, id: string): Promise<string | undefined> {
  const { top } = await repoPaths(root);
  const r = await git(top, ["rev-parse", "--verify", "-q", `${heldEditStepRef(id)}^{commit}`], { ok: [0, 1] });
  return r.code === 0 ? r.out : undefined;
}

/** One file of a held step: what the failed step left (`held`) and what it was at the last good step (`parent`); null: no file. */
export interface HeldFile {
  held: string | null;
  parent: string | null;
}

/**
 * RN-10 `fix` (#443): the files of run `id`'s held step, root-relative, each with its text in the held step and at its
 * parent (the last good step it was held on top of). Undefined when no step is held for `id`.
 */
export async function heldEditStepFiles(root: string, id: string): Promise<Map<string, HeldFile> | undefined> {
  const sha = await readHeldEditStep(root, id);
  if (!sha) return undefined;
  const { top, prefix } = await repoPaths(root);
  const listed = (await git(top, ["diff-tree", "-r", "--no-renames", "--name-only", "-z", `${sha}^`, sha])).out;
  const blob = async (rev: string, path: string): Promise<string | null> => {
    const r = await git(top, ["cat-file", "blob", `${rev}:${path}`], { ok: [0, 128], raw: true });
    return r.code === 0 ? r.out : null;
  };
  const out = new Map<string, HeldFile>();
  for (const path of listed.split("\0").filter(Boolean)) {
    if (!path.startsWith(prefix)) continue;
    out.set(path.slice(prefix.length), { held: await blob(sha, path), parent: await blob(`${sha}^`, path) });
  }
  return out;
}

/** Undo the step (RN-10 `undo-step`): its files are already back, so only the held commit goes. */
export async function dropHeldEditStep(root: string, id: string): Promise<boolean> {
  const { top } = await repoPaths(root);
  const r = await git(top, ["update-ref", "-d", heldEditStepRef(id)], { ok: [0, 1] });
  return r.code === 0;
}

/** The run ids that have a held step kept under {@link HELD_STEP_PREFIX}. */
export async function listHeldEditSteps(root: string): Promise<string[]> {
  const { top } = await repoPaths(root);
  const out = (await git(top, ["for-each-ref", "--format=%(refname)", HELD_STEP_PREFIX])).out;
  return out
    .split("\n")
    .filter((ref) => ref.startsWith(HELD_STEP_PREFIX))
    .map((ref) => ref.slice(HELD_STEP_PREFIX.length));
}

/**
 * Drop the held steps no one can pick on any more (RN-10 cleanup, #443): every held step whose run `keep` does not
 * name. A failure card lives only as long as the daemon that showed it, so once it is gone (the daemon restarted, or
 * newer cards pushed it out) its held step would stay in the repo for ever. The session never moved onto a held
 * step, so dropping one changes no file. Returns the run ids dropped; one git would not drop is left for next time.
 * The run scheduler's held steps share the prefix; it is not wired into the daemon yet, so none are live here.
 */
export async function pruneHeldEditSteps(root: string, keep: (runId: string) => boolean): Promise<string[]> {
  const { top } = await repoPaths(root);
  const dropped: string[] = [];
  for (const id of await listHeldEditSteps(root)) {
    if (keep(id)) continue;
    const r = await git(top, ["update-ref", "-d", `${HELD_STEP_PREFIX}${id}`], { ok: [0, 1] });
    if (r.code === 0) dropped.push(id);
  }
  return dropped;
}
