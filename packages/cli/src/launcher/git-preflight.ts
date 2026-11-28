/**
 * The git check the desktop launcher runs before a project opens (#1473). Cloning, variants (branches and
 * worktrees) and hand-off all need git, so a designer is told once, early and in plain words, what is missing
 * and what fixes it. The routes are routes/git.ts; the step is packages/ui/src/launcher/steps/git.tsx.
 *
 * ## Interface
 * - `gitPreflight(folder, deps?)` resolves a {@link GitPreflight}: `ok` (nothing stops this project from
 *   opening), `git` (is git there, does it run, is it new enough), `identity` (the name and email commits are
 *   signed with, for that folder) and, when something is wrong, one `problem` with a `title`, a `message`,
 *   the `action` that fixes it and `blocking`. It never throws for a machine that is not ready: that is an
 *   answer, not an error.
 * - `setIdentity({ folder, name, email, scope }, deps?)` writes `user.name` and `user.email`: for that
 *   repository only (`scope: "project"`, its `.git/config`) or for every repository (`"computer"`, the
 *   user's own git config). Nothing here ever chooses `"computer"` by itself.
 * - `startAppleInstall(deps?)` runs `xcode-select --install`, which opens Apple's own installer window and
 *   returns at once. It is only ever called because the designer pressed Install. Nothing is installed
 *   silently and nothing here uses `sudo`.
 *
 * ## What is told apart
 * | `git.state`   | Meaning | `problem.action` |
 * |---|---|---|
 * | `ok`          | git runs and is {@link MIN_GIT_VERSION} or newer | (identity is checked next) |
 * | `apple-tools` | a Mac without Apple's developer tools: `/usr/bin/git` is a stub that only asks to install them | `apple-install` |
 * | `missing`     | no git on PATH | `link` to the installer (Git for Windows on Windows) |
 * | `too-old`     | git runs but is older than {@link MIN_GIT_VERSION} | `link`, or `recheck` after a Software Update on a Mac |
 * | `broken`      | git is there but does not run (for one, Apple's license is not accepted yet) | `recheck` |
 *
 * ## The Mac stub is never run
 * On a Mac, `/usr/bin/git` always exists. Without the developer tools, running it opens a system dialog.
 * So before running a git that lives in `/usr/bin`, `xcode-select -p` is asked where the tools are (it prints
 * a folder, or fails, and never opens anything); git is only run when that folder holds a real git. A git
 * anywhere else (Homebrew, a test's fake) is run directly, and one that answers the way the stub does
 * ("xcode-select: note: No developer tools were found") is reported as `apple-tools` too.
 *
 * ## The minimum version
 * {@link MIN_GIT_VERSION} is the newest git feature the product calls: `git switch` (2.23, August 2019), used
 * by hand-off. Everything else is older (`worktree add`/`list --porcelain` 2.7, `cat-file --filters` 2.11).
 * Raise it here when the code starts to call something newer.
 *
 * ## Identity never blocks
 * Opening and editing a project needs no name or email; only a commit does (variants, hand-off). So a missing
 * identity is reported (`identity.state: "missing"`, and as the `problem` when git itself is fine) with
 * `blocking: false` and `ok: true`: the launcher does not stop a designer at the door for it. The step offers
 * the two fields, with a way past them, only when it is on screen anyway (git was just installed). Whatever
 * commits first can read `identity` from `check` and save through `setIdentity`.
 * It is only checked inside a git repository (a folder that is not one cannot commit yet). `user.name` and
 * `user.email` are read as git itself would for that folder (the repository's config, then the user's).
 * `INSPA_GIT` names another git to run, as it does for clone.ts.
 */
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import path from "node:path";

export const MIN_GIT_VERSION = "2.23";

export type GitState = "ok" | "missing" | "apple-tools" | "too-old" | "broken";
export type IdentityState = "ok" | "missing" | "skipped";
export type GitProblemCode = GitState extends infer S ? (S extends "ok" ? never : S) | "identity" : never;

export type GitAction =
  /** Start Apple's installer (`POST /api/launcher/git/apple-tools`), then check again. */
  | { kind: "apple-install"; label: string }
  /** A page to install git from; the designer comes back and checks again. */
  | { kind: "link"; label: string; url: string }
  /** Ask for a name and an email (`POST /api/launcher/git/identity`). */
  | { kind: "identity" }
  /** Nothing Inspa can start: the message says what to do, then check again. */
  | { kind: "recheck" };

export interface GitProblem {
  code: GitProblemCode;
  /** One sentence: what is wrong. */
  title: string;
  /** Why it matters and what to do, in plain words. */
  message: string;
  action: GitAction;
  /** False for something the project can open without (a missing name and email): offered, never required. */
  blocking: boolean;
}

export interface GitPreflight {
  /** True when nothing stops the project from opening (git works): the step is skipped. A problem that does not block may still be there. */
  ok: boolean;
  platform: "mac" | "windows" | "linux";
  git: { state: GitState; version: string | null; minVersion: string };
  identity: {
    state: IdentityState;
    name: string | null;
    email: string | null;
    /** Is the folder in a git repository, so the identity can be kept for this project only? */
    inRepo: boolean;
  };
  problem: GitProblem | null;
}

export interface ExecResult {
  /** The exit code; null when it was killed or never started. */
  code: number | null;
  stdout: string;
  stderr: string;
  /** The file was not there to run. */
  notFound: boolean;
}

/** Everything the check reads from the machine, so tests can be any machine. */
export interface PreflightDeps {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  exec(file: string, args: readonly string[], env: Record<string, string | undefined>): Promise<ExecResult>;
  isFile(file: string): boolean;
}

/** A request the git routes refuse, with the sentence to show. */
export class GitPreflightError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GitPreflightError";
  }
}

const EXEC_TIMEOUT_MS = 10_000;

export function machineDeps(env: Record<string, string | undefined> = process.env, platform: NodeJS.Platform = process.platform): PreflightDeps {
  return {
    platform,
    env,
    exec: (file, args, childEnv) =>
      new Promise((resolve) => {
        execFile(file, [...args], { env: childEnv as NodeJS.ProcessEnv, timeout: EXEC_TIMEOUT_MS, windowsHide: true, encoding: "utf8" }, (error, stdout, stderr) => {
          const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
          resolve({ code, stdout: String(stdout), stderr: String(stderr), notFound: (error as NodeJS.ErrnoException | null)?.code === "ENOENT" });
        });
      }),
    isFile: (file) => {
      try {
        return statSync(file).isFile();
      } catch {
        return false;
      }
    },
  };
}

/** Where `command` is on PATH, as the system would find it; a command given as a path is that path. Null when nowhere. */
export function findOnPath(command: string, deps: Pick<PreflightDeps, "platform" | "env" | "isFile">): string | null {
  const win = deps.platform === "win32";
  const p = win ? path.win32 : path.posix;
  const exts = win ? ["", ...(deps.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  const hit = (base: string) => exts.map((ext) => base + ext).find((file) => deps.isFile(file)) ?? null;
  if (/[\\/]/.test(command)) return hit(command);
  const dirs = (deps.env.PATH ?? deps.env.Path ?? "").split(p.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const found = hit(p.join(dir, command));
    if (found) return found;
  }
  return null;
}

/** "git version 2.39.5 (Apple Git-154)" → [2, 39]. Null when it is not a git version line. */
export function parseGitVersion(output: string): { major: number; minor: number; text: string } | null {
  const m = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(output);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), text: [m[1], m[2], m[3]].filter(Boolean).join(".") };
}

function oldEnough(v: { major: number; minor: number }): boolean {
  const [major, minor] = MIN_GIT_VERSION.split(".").map(Number) as [number, number];
  return v.major > major || (v.major === major && v.minor >= minor);
}

/** The environment git runs in here: never a prompt, and messages in English so they can be read. */
const gitEnv = (env: Record<string, string | undefined>) => ({ ...env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", LANG: "C" });

const APPLE_STUB = /xcode-select|xcrun|developer tools/i;
const APPLE_LICENSE = /license/i;
const APPLE_BIN = "/usr/bin";

/** Does this Mac have Apple's developer tools, with a git in them? Asks `xcode-select -p`, which never opens a dialog. */
async function appleToolsInstalled(deps: PreflightDeps): Promise<boolean> {
  const xcodeSelect = findOnPath("xcode-select", deps);
  if (!xcodeSelect) return false;
  const r = await deps.exec(xcodeSelect, ["-p"], gitEnv(deps.env));
  const dir = r.stdout.trim().split("\n")[0]?.trim();
  return r.code === 0 && !!dir && deps.isFile(path.posix.join(dir, "usr", "bin", "git"));
}

interface FoundGit {
  state: GitState;
  /** The git to run, when there is one. */
  file: string | null;
  version: string | null;
  /** Apple's own git (in /usr/bin): it is updated by Software Update, not by an installer. */
  apple: boolean;
  /** git's own words when it would not run. */
  detail: string;
}

async function findGit(deps: PreflightDeps): Promise<FoundGit> {
  const mac = deps.platform === "darwin";
  const file = findOnPath(deps.env.INSPA_GIT || "git", deps);
  const apple = mac && !!file && path.posix.dirname(file) === APPLE_BIN;
  const none = { file: null, version: null, apple, detail: "" };
  if (mac && (!file || apple) && !(await appleToolsInstalled(deps))) {
    // No tools: /usr/bin/git is the stub (do not run it). With no git anywhere, the tools are still the fix
    // when this Mac can install them.
    return { ...none, state: file || findOnPath("xcode-select", deps) ? "apple-tools" : "missing" };
  }
  if (!file) return { ...none, state: "missing" };
  const r = await deps.exec(file, ["--version"], gitEnv(deps.env));
  if (r.notFound) return { ...none, state: "missing" };
  const said = `${r.stdout}\n${r.stderr}`.trim();
  if (r.code !== 0) {
    if (mac && APPLE_STUB.test(said) && !APPLE_LICENSE.test(said)) return { ...none, state: "apple-tools" };
    return { ...none, file, state: "broken", detail: said.split("\n")[0]?.trim().slice(0, 300) ?? "" };
  }
  const version = parseGitVersion(r.stdout);
  if (!version) return { ...none, file, state: "broken", detail: said.split("\n")[0]?.trim().slice(0, 300) ?? "" };
  return { state: oldEnough(version) ? "ok" : "too-old", file, version: version.text, apple, detail: "" };
}

const LINKS = {
  mac: { label: "Open the git download page", url: "https://git-scm.com/download/mac" },
  windows: { label: "Get the Git for Windows installer", url: "https://git-scm.com/download/win" },
  linux: { label: "See how to install git on Linux", url: "https://git-scm.com/download/linux" },
} as const;

const WHY = "Inspa uses git to keep every version of your work and to hand it to your team.";

function gitProblem(found: FoundGit, platform: GitPreflight["platform"]): GitProblem | null {
  const problem = unfitGit(found, platform);
  return problem && { ...problem, blocking: true };
}

function unfitGit(found: FoundGit, platform: GitPreflight["platform"]): Omit<GitProblem, "blocking"> | null {
  switch (found.state) {
    case "ok":
      return null;
    case "apple-tools":
      return {
        code: "apple-tools",
        title: "Inspa needs Apple's developer tools (about 1 GB)",
        message: `They include git. ${WHY} Install opens Apple's own installer: follow it, then come back here.`,
        action: { kind: "apple-install", label: "Install" },
      };
    case "missing":
      return {
        code: "missing",
        title: "Inspa needs git, and it isn't on this computer",
        message:
          platform === "windows"
            ? `${WHY} Download Git for Windows, run the installer with the choices it suggests, then come back here and check again.`
            : platform === "mac"
              ? `${WHY} Install git from its download page, then come back here and check again.`
              : `${WHY} Install git with your system's package manager, then come back here and check again.`,
        action: { kind: "link", ...LINKS[platform] },
      };
    case "too-old": {
      const title = `The git on this computer is too old (${found.version})`;
      if (found.apple) {
        return {
          code: "too-old",
          title,
          message: `Inspa needs git ${MIN_GIT_VERSION} or newer. It comes with Apple's developer tools: open System Settings, then General, then Software Update, install the update for Command Line Tools, and check again.`,
          action: { kind: "recheck" },
        };
      }
      return {
        code: "too-old",
        title,
        message: `Inspa needs git ${MIN_GIT_VERSION} or newer. Install the current one, then come back here and check again.`,
        action: { kind: "link", ...LINKS[platform] },
      };
    }
    case "broken":
      return {
        code: "broken",
        title: "Git is on this computer, but it isn't working",
        message: APPLE_LICENSE.test(found.detail)
          ? "Apple's developer tools are waiting for their license to be accepted. Open Xcode once, accept the license, then check again."
          : `It answered: "${found.detail || "nothing"}". Installing git again usually fixes this. If it does not, send that sentence to an engineer.`,
        action: APPLE_LICENSE.test(found.detail) ? { kind: "recheck" } : { kind: "link", ...LINKS[platform] },
      };
  }
}

const IDENTITY_PROBLEM: GitProblem = {
  code: "identity",
  title: "Git needs your name and email",
  message: "They are written on every version you save, so your team can see who made a change. They stay on this computer until you share your work. You can open the project without them.",
  action: { kind: "identity" },
  blocking: false,
};

async function readIdentity(git: string, folder: string, deps: PreflightDeps): Promise<GitPreflight["identity"]> {
  const run = (...args: string[]) => deps.exec(git, ["-C", folder, ...args], gitEnv(deps.env));
  const inside = await run("rev-parse", "--is-inside-work-tree");
  if (inside.code !== 0 || inside.stdout.trim() !== "true") return { state: "skipped", name: null, email: null, inRepo: false };
  const value = async (key: string) => {
    const r = await run("config", "--get", key);
    return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
  };
  const [name, email] = [await value("user.name"), await value("user.email")];
  return { state: name && email ? "ok" : "missing", name, email, inRepo: true };
}

const platformName = (p: NodeJS.Platform): GitPreflight["platform"] => (p === "darwin" ? "mac" : p === "win32" ? "windows" : "linux");

export async function gitPreflight(folder: string, deps: PreflightDeps = machineDeps()): Promise<GitPreflight> {
  const platform = platformName(deps.platform);
  const found = await findGit(deps);
  const git = { state: found.state, version: found.version, minVersion: MIN_GIT_VERSION };
  const noIdentity: GitPreflight["identity"] = { state: "skipped", name: null, email: null, inRepo: false };
  if (found.state !== "ok" || !found.file) return { ok: false, platform, git, identity: noIdentity, problem: gitProblem(found, platform) };
  const identity = await readIdentity(found.file, folder, deps);
  const problem = identity.state === "missing" ? IDENTITY_PROBLEM : null;
  return { ok: true, platform, git, identity, problem };
}

export type IdentityScope = "project" | "computer";

/** A name or an email git can store: one line, not empty, not something git would read as an option. */
function identityValue(value: unknown, what: "name" | "email"): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new GitPreflightError(400, what === "name" ? "Type your name." : "Type your email address.");
  if (text.length > 200 || /[\r\n\0<>]/.test(text) || text.startsWith("-")) {
    throw new GitPreflightError(400, what === "name" ? "That name can't be used: keep it to one line, without < or >, and not starting with a dash." : "That doesn't look like an email address. It should look like you@example.com.");
  }
  if (what === "email" && !/^[^\s@]+@[^\s@]+$/.test(text)) throw new GitPreflightError(400, "That doesn't look like an email address. It should look like you@example.com.");
  return text;
}

export interface SetIdentity {
  folder: string;
  name: unknown;
  email: unknown;
  /** `"project"`: this repository only. `"computer"`: the user's own git config, for every repository. */
  scope: unknown;
}

/** Write the name and email, then answer the check again. */
export async function setIdentity(req: SetIdentity, deps: PreflightDeps = machineDeps()): Promise<GitPreflight> {
  const name = identityValue(req.name, "name");
  const email = identityValue(req.email, "email");
  if (req.scope !== "project" && req.scope !== "computer") throw new GitPreflightError(400, 'Say where to keep them: "scope" is "project" or "computer".');
  const before = await gitPreflight(req.folder, deps);
  const git = findOnPath(deps.env.INSPA_GIT || "git", deps);
  if (before.git.state !== "ok" || !git) throw new GitPreflightError(409, before.problem?.title ?? "Git isn't ready on this computer yet.");
  if (req.scope === "project" && !before.identity.inRepo) {
    throw new GitPreflightError(409, "This folder is not a git project yet, so there is nowhere in it to keep your name. Choose every project on this computer instead.");
  }
  const where = req.scope === "project" ? ["-C", req.folder, "config", "--local"] : ["config", "--global"];
  for (const [key, value] of [
    ["user.name", name],
    ["user.email", email],
  ] as const) {
    const r = await deps.exec(git, [...where, key, value], gitEnv(deps.env));
    if (r.code !== 0) {
      throw new GitPreflightError(500, `Git could not save your ${key === "user.name" ? "name" : "email"}${r.stderr.trim() ? `: ${r.stderr.trim().split("\n")[0]}` : "."}`);
    }
  }
  return gitPreflight(req.folder, deps);
}

export interface AppleInstall {
  /** Apple's installer window was asked to open. */
  started: boolean;
  message: string;
}

/** Open Apple's installer for the developer tools. Only on a Mac, and only because the designer asked. */
export async function startAppleInstall(deps: PreflightDeps = machineDeps()): Promise<AppleInstall> {
  if (deps.platform !== "darwin") throw new GitPreflightError(400, "Apple's developer tools can only be installed on a Mac.");
  const xcodeSelect = findOnPath("xcode-select", deps);
  const r = xcodeSelect ? await deps.exec(xcodeSelect, ["--install"], gitEnv(deps.env)) : null;
  const said = r ? `${r.stdout}\n${r.stderr}` : "";
  if (r?.code === 0) return { started: true, message: "Apple's installer is open. Follow it; it can take a while. Inspa carries on by itself when it is done." };
  if (/already installed/i.test(said)) {
    return { started: false, message: "Apple says the developer tools are already installed. If git still doesn't work, open System Settings, then General, then Software Update, and install any update for Command Line Tools." };
  }
  // The installer is already open from an earlier press: nothing more to start.
  if (/already (in progress|running)|currently being installed/i.test(said)) return { started: true, message: "Apple's installer is already open. Follow it; Inspa carries on by itself when it is done." };
  throw new GitPreflightError(500, "Apple's installer didn't start. Restart your Mac and try again, or ask an engineer to install the Xcode Command Line Tools.");
}
