/**
 * Compare with main (#303): run the app from the repo's base branch (`main`, or the configured
 * one) next to the design session, so the designer sees the whole change against what shipped.
 *
 * The baseline is the repo's own code at that branch, never a stored screenshot: a detached git
 * worktree at `<root>/.inspa/worktrees/compare-base` plus a dev server in it, started with the
 * same machinery as variants ({@link npmDevServer}, {@link excludeDevServerDirs}). No branch is
 * ever created. `start()` reuses a running base for the same commit, `stop()` kills the server and
 * removes the worktree; both are safe to call more than once. Live bases are also stopped by
 * {@link stopAllCompareBases} (the CLI calls it on exit).
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { getFreePort, npmDevServer, type DevServerStarter, type RunningDevServer } from "./devserver.js";
import { repoPaths } from "./edit/git.js";
import { ensureScratchDir, SCRATCH_DIR } from "./scratch.js";
import { excludeDevServerDirs } from "./variants.js";
import { resolveConfigFile } from "./legacy-names.js";

export interface CompareBaseInfo {
  /** The branch (or ref) asked for, e.g. `main`. */
  ref: string;
  /** What it resolved to, e.g. `main` or `origin/main`. */
  resolvedRef: string;
  /** The commit the worktree is at. */
  commit: string;
  /** The base app's dev server. */
  url: string;
  /** Absolute path of the worktree. */
  worktree: string;
  /** Absolute path of the app root inside it (where its dev server runs). */
  appDir: string;
}

export interface CompareBaseOptions {
  /** App root (inside a git repository). */
  root: string;
  /**
   * Branch to compare with. Default: `"baseBranch"` in the app's `inspa.config.json`, else `main`
   * (falling back to `master` when there is no `main`).
   */
  ref?: string;
  /** Starts the base's dev server. Default: `npm run dev -- --port <p> --strictPort`, like variants. */
  startDevServer?: DevServerStarter;
  /** Worktree folder name under `.inspa/worktrees/`. Default `compare-base`. */
  name?: string;
}

export interface CompareBase {
  /** Start the base app (or reuse the running one when its branch still points at the same commit). */
  start(): Promise<CompareBaseInfo>;
  /** Stop the dev server and remove the worktree. Never throws; safe to call twice. */
  stop(): Promise<void>;
  /** The running base, if any. */
  current(): CompareBaseInfo | undefined;
}

export class CompareBaseError extends Error {
  override name = "CompareBaseError";
}

const live = new Set<CompareBase>();

function exec(cmd: string, args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) || (err && !stderr ? err.message : "") });
    });
  });
}

/** Which refs to try for `ref`: the local branch, then the remote one (`main` also tries `master`). */
export function baseRefCandidates(ref: string, explicit: boolean): string[] {
  const names = explicit ? [ref] : [ref, "master"];
  return names.flatMap((n) => (n.includes("/") ? [n] : [n, `origin/${n}`]));
}

/** Resolve the base branch to a commit, or throw a CompareBaseError saying what was tried. */
export async function resolveBaseRef(root: string, ref?: string): Promise<{ resolvedRef: string; commit: string }> {
  const want = ref?.trim() || "main";
  const tried = baseRefCandidates(want, !!ref?.trim());
  for (const r of tried) {
    const out = await exec("git", ["rev-parse", "--verify", "--quiet", `${r}^{commit}`], root);
    if (out.code === 0 && out.stdout.trim()) return { resolvedRef: r, commit: out.stdout.trim() };
  }
  throw new CompareBaseError(`No branch "${want}" to compare with (tried ${tried.join(", ")}).`);
}

/** `"baseBranch"` from `<root>/inspa.config.json`, if it names one. */
export async function configuredBaseBranch(root: string): Promise<string | undefined> {
  try {
    const cfg = JSON.parse(await readFile(resolveConfigFile(root) ?? path.join(root, "inspa.config.json"), "utf8")) as unknown;
    const v = cfg && typeof cfg === "object" ? (cfg as Record<string, unknown>)["baseBranch"] : undefined;
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  } catch {
    return undefined;
  }
}

async function removeWorktree(repo: string, worktree: string): Promise<void> {
  // A successful `worktree remove` drops its own registration; prune only when the folder was
  // already gone or couldn't be removed through git (#657: one spawn fewer per worktree).
  const removed = existsSync(worktree) && (await exec("git", ["worktree", "remove", "--force", worktree], repo)).code === 0;
  if (!removed) {
    await rm(worktree, { recursive: true, force: true });
    await exec("git", ["worktree", "prune"], repo);
  }
}

/** A base-branch app for "Compare with main". Nothing runs until `start()`. */
export function createCompareBase(opts: CompareBaseOptions): CompareBase {
  const root = path.resolve(opts.root);
  const startServer = opts.startDevServer ?? npmDevServer();
  const worktree = path.join(root, SCRATCH_DIR, "worktrees", opts.name ?? "compare-base");
  let info: CompareBaseInfo | undefined;
  let server: RunningDevServer | undefined;
  let starting: Promise<CompareBaseInfo> | undefined;
  /** Bumped by stop(): a start that finishes after it cleans up after itself. */
  let generation = 0;

  async function teardown(): Promise<void> {
    const s = server;
    server = undefined;
    info = undefined;
    await s?.stop().catch(() => undefined);
    await removeWorktree(root, worktree).catch(() => undefined);
  }

  async function doStart(gen: number): Promise<CompareBaseInfo> {
    const inRepo = await repoPaths(root).catch(() => undefined);
    if (!inRepo) throw new CompareBaseError(`${root} is not inside a git repository.`);
    const relRoot = inRepo.prefix.replace(/\/+$/, "");
    const ref = opts.ref?.trim() || (await configuredBaseBranch(root));
    const { resolvedRef, commit } = await resolveBaseRef(root, ref);
    if (info && server && info.commit === commit) return info;
    await teardown();

    await ensureScratchDir(root);
    await mkdir(path.dirname(worktree), { recursive: true });
    await removeWorktree(root, worktree); // left over from a run that didn't exit cleanly
    const add = await exec("git", ["worktree", "add", "--detach", worktree, commit], root);
    if (add.code !== 0) {
      throw new CompareBaseError(`Could not check out ${resolvedRef}: ${(add.stderr || add.stdout).trim()}`);
    }
    const appDir = relRoot ? path.join(worktree, relRoot) : worktree;
    try {
      await excludeDevServerDirs(worktree).catch(() => undefined);
      if (!existsSync(appDir)) throw new CompareBaseError(`${relRoot} doesn't exist on ${resolvedRef}.`);
      let started: RunningDevServer;
      try {
        started = await startServer({ cwd: appDir, port: await getFreePort() });
      } catch (e) {
        throw new CompareBaseError(`The dev server for ${resolvedRef} didn't start: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (gen !== generation) {
        await started.stop().catch(() => undefined);
        throw new CompareBaseError("Compare with main was turned off while it was starting.");
      }
      server = started;
      info = { ref: ref ?? "main", resolvedRef, commit, url: started.url, worktree, appDir };
      live.add(base);
      return info;
    } catch (e) {
      await removeWorktree(root, worktree).catch(() => undefined);
      throw e;
    }
  }

  const base: CompareBase = {
    start() {
      starting ??= doStart(generation).finally(() => {
        starting = undefined;
      });
      return starting;
    },
    async stop() {
      generation++;
      live.delete(base);
      await starting?.catch(() => undefined);
      await teardown();
    },
    current: () => info,
  };
  return base;
}

/** Stop every running compare base (used when the CLI exits). Never throws. */
export async function stopAllCompareBases(): Promise<void> {
  await Promise.all([...live].map((b) => b.stop()));
}
