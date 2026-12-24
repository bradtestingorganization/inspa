/**
 * An agent's own copy of the app, so it can work while you, or another agent, change the design: a git worktree at a
 * checkpoint of the session, `<root>/.inspa/worktrees/<id>`, with what git doesn't carry (Inspa's settings, the ignored
 * `.env` files). What the agent changed comes back as a patch, which the session takes as one step (`applyStep`).
 *
 * The folder carries the scheduler's lane mark, so one a crash left behind is removed at the next start (`cleanupLanes`).
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { LANE_MARK } from "./agent/scheduler.js";
import { repoPaths } from "./edit/git.js";
import { isEditRunning } from "./edit/run.js";
import { ensureScratchDir, SCRATCH_DIR } from "./scratch.js";
import { prepareDesign } from "./session/designs.js";
import { isRuntimeSession, noteRuntimeSession } from "./source-resolve.js";
import { removeWorktree } from "./worktree.js";

export interface AgentCopy {
  /** The app's folder in the copy. */
  readonly root: string;
  /** The commit it was made from. */
  readonly base: string;
  /** What changed in `files` (relative to the app's folder) since {@link base}, as a binary patch of the whole repo. */
  patch(files: readonly string[]): Promise<Buffer>;
  /** Removes the copy. Safe to call twice; never throws. */
  close(): Promise<void>;
}

/** The copies open now, by the app they are of. */
const open = new Map<string, number>();

/** Something works on the app in `root`: an edit in it, or an agent in a copy of it. */
export const agentsAtWork = (root: string): boolean => isEditRunning(root) || (open.get(resolve(root)) ?? 0) > 0;

function git(cwd: string, args: string[], opts: { env?: Record<string, string>; input?: string } = {}): Promise<Buffer> {
  return new Promise((done, fail) => {
    const child = execFile(
      "git",
      ["-c", "core.quotepath=off", "-c", "core.splitIndex=false", ...args],
      { cwd, env: { ...process.env, ...opts.env }, encoding: "buffer", maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => (err ? fail(new Error(`git ${args[0]} failed: ${stderr.toString().trim() || err.message}`)) : done(stdout)),
    );
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(opts.input ?? "");
  });
}

export async function openAgentCopy(root: string, base: string): Promise<AgentCopy> {
  const key = resolve(root);
  open.set(key, (open.get(key) ?? 0) + 1);
  const dir = join(key, SCRATCH_DIR, "worktrees", randomUUID());
  let forget: (() => void) | undefined;
  let closing: Promise<void> | undefined;
  let top = key;
  const close = () =>
    (closing ??= (async () => {
      forget?.();
      await removeWorktree(top, dir).catch(() => undefined);
      await rm(dir + LANE_MARK, { force: true }).catch(() => undefined);
      open.set(key, open.get(key)! - 1);
    })());
  try {
    const paths = await repoPaths(key);
    top = paths.top;
    await ensureScratchDir(key);
    await mkdir(dirname(dir), { recursive: true });
    await writeFile(dir + LANE_MARK, "");
    await git(top, ["worktree", "add", "--detach", "--quiet", dir, base]);
    const app = resolve(dir, paths.prefix);
    await mkdir(app, { recursive: true });
    await prepareDesign(key, app, dir);
    await copyFile(join(key, SCRATCH_DIR, "rules.md"), join(app, SCRATCH_DIR, "rules.md")).catch(() => undefined);
    if (isRuntimeSession(key)) forget = noteRuntimeSession(app);
    return {
      root: app,
      base,
      close,
      async patch(files) {
        const tmp = await mkdtemp(join(tmpdir(), "inspa-copy-"));
        const env = { GIT_INDEX_FILE: join(tmp, "index") };
        try {
          await git(dir, ["read-tree", base], { env });
          if (files.length)
            await git(dir, ["update-index", "--add", "--remove", "-z", "--stdin"], { env, input: files.map((f) => `${paths.prefix}${f}\0`).join("") });
          return await git(dir, ["diff", "--cached", "--binary", "--no-renames", "--no-color", "--no-ext-diff", base], { env });
        } finally {
          await rm(tmp, { recursive: true, force: true });
        }
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
