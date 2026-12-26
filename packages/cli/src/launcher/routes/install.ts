/**
 * Install routes for the desktop launcher (#1476): the launcher's Install step (packages/ui/src/launcher/steps/install/)
 * asks these; the work itself is ../package-manager.ts and ../install.ts (#1475).
 *
 * - `POST /api/launcher/install/check {path}` answers `{ needed, reason }`. `needed` is false when the packages are
 *   in place (`needsInstall`), when an HTML/CSS project's pages use none, when the folder has no package.json (opening it then says what is wrong), and when the
 *   folder has no node_modules of its own but every package it names is found in a folder above it (a package inside
 *   a larger repository that installs from its top). It is true while an install of that project is running.
 * - `POST /api/launcher/install/start {path}` starts the install and answers its state (below). One install runs per
 *   install root: a second start joins the one that is running; after it ended, a start is a retry.
 * - `POST /api/launcher/install/fix {path}` (after a failure: Fix with AI) asks the person's AI why it failed, installs again
 *   the way it says, and answers like a start. ../install-fix.ts says what the AI may choose; it changes no project file.
 * - `GET /api/launcher/install/status?path=<folder>&since=<n>` answers the state, with the log lines from line `n` on.
 * - `POST /api/launcher/install/cancel {path}` stops it, with every process it started, and answers the state.
 *
 * The state is what a designer reads, never the manager's output:
 *
 *     { status: "running" | "done" | "failed" | "cancelled" | "none",
 *       manager: "pnpm", phase: "downloading", text: "Getting 412 packages", done?: 128, total?: 412,
 *       note?: "pnpm is not on this computer yet. Inspa is downloading it into its own folder (...) ...",
 *       failure?: { kind, what, fix },          // failed: the cause and what to do, in plain words
 *       warnings?: string[],                    // done: e.g. build scripts pnpm skipped
 *       logStart, logLength, log: string[] }    // the raw output, for Details: lines `logStart`..`logLength`
 *
 * A package manager that is missing is obtained by `ensurePackageManager` and by nothing else: into Inspa's own
 * tools folder, never globally, never with sudo or a remote script. While that happens `note` says what is being
 * fetched and where it goes.
 *
 * Every install still running when the launcher closes is stopped with it.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { isStaticProject } from "../../static/project.js";
import { editAgentOf } from "../../data-api.js";
import { askForFix, saveInstallFix, type InstallFix, type TriedInstall } from "../install-fix.js";
import { runInstall, scrubSecrets, type InstallPhase, type InstallRun } from "../install.js";
import { detectPackageManager, ensurePackageManager, installState, MANAGER_NAMES, toolsDir, type PackageManager } from "../package-manager.js";
import { projectToolchain, toolchainView, type ToolchainView } from "../runtime.js";
import type { LauncherContext, LauncherRoute } from "../server.js";

export type InstallStatus = "running" | "done" | "failed" | "cancelled";

/** What the routes answer about one install. */
export interface InstallView {
  status: InstallStatus | "none";
  /** The package manager's name as written in a sentence ("Yarn"); null when nothing was started. */
  manager: string | null;
  phase: InstallPhase | null;
  /** The current step in plain words. */
  text: string;
  done?: number;
  total?: number;
  /** Set while (and after) a missing package manager is fetched: what, and where it goes. */
  note?: string;
  failure?: { kind: string; what: string; fix: string };
  warnings?: string[];
  /** Which Node.js and package manager ran the install, and a sentence when it is not what the project asks for (runtime.ts, #1469). */
  toolchain?: ToolchainView;
  /** Index of the first line in `log`. */
  logStart: number;
  /** Lines of output so far. */
  logLength: number;
  log: string[];
}

interface Job {
  root: string;
  manager: PackageManager;
  status: InstallStatus;
  /** The step shown before the manager itself reports one, and after it ended. */
  text: string;
  phase: InstallPhase;
  note: string | null;
  /** Output of finding or fetching the manager; the install's own output follows it. */
  prelude: string[];
  run: InstallRun | null;
  failure: InstallView["failure"] | null;
  warnings: string[];
  toolchain: ToolchainView | null;
  cancelled: boolean;
  /** Stops the AI while it works out a fix. */
  stopAsking: AbortController;
  /** Resolves when nothing of this job is running any more. Never rejects. */
  ended: Promise<void>;
}

class InstallRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const STATE_KEY = "install";
const CANCELLED = { kind: "cancelled", what: "The install was stopped.", fix: "Start it again when you are ready." };

/** The installs of one launcher, by install root; all stopped when the launcher closes. */
function jobsOf(launcher: LauncherContext): Map<string, Job> {
  let jobs = launcher.state.get(STATE_KEY) as Map<string, Job> | undefined;
  if (!jobs) {
    jobs = new Map();
    launcher.state.set(STATE_KEY, jobs);
    const all = jobs;
    launcher.onClose(async () => {
      await Promise.all([...all.values()].map((job) => stop(job)));
    });
  }
  return jobs;
}

function folderOf(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new InstallRequestError(400, 'Send the project folder as {"path": "/full/path"}.');
  if (!path.isAbsolute(value)) throw new InstallRequestError(400, `"path" must be a full path starting from the root of the disk (got "${value}").`);
  return value;
}

const isFolder = (dir: string): boolean => {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/** Do an HTML/CSS project's pages load anything from node_modules? Without that, its packages are only for its own build. */
const pagesUsePackages = (dir: string): boolean =>
  readdirSync(dir).some((f) => /\.html?$/i.test(f) && readFileSync(path.join(dir, f), "utf8").includes("node_modules/"));

/**
 * Is every package the folder's package.json names found in a node_modules at or above it? That is how Node
 * itself looks them up, so a package that sits inside a repository installed from its top needs nothing more.
 */
export function dependenciesResolvable(dir: string): boolean {
  let manifest: { dependencies?: unknown; devDependencies?: unknown };
  try {
    manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as typeof manifest;
  } catch {
    return false;
  }
  const names = [manifest.dependencies, manifest.devDependencies].flatMap((group) => (typeof group === "object" && group !== null ? Object.keys(group) : []));
  return names.every((name) => {
    for (let at = dir; ; at = path.dirname(at)) {
      if (existsSync(path.join(at, "node_modules", name, "package.json"))) return true;
      if (path.dirname(at) === at) return false;
    }
  });
}

/** Does the project in `dir` need the Install step? */
export function checkInstall(dir: string, jobs?: ReadonlyMap<string, Job>): { needed: boolean; reason: string } {
  if (!isFolder(dir) || !existsSync(path.join(dir, "package.json"))) return { needed: false, reason: "not-a-package" };
  if (isStaticProject(dir) && !pagesUsePackages(dir)) return { needed: false, reason: "not-used" };
  const state = installState(dir);
  if (jobs?.get(state.root)?.status === "running") return { needed: true, reason: "installing" };
  if (!state.needed) return { needed: false, reason: state.reason };
  if (state.reason === "no-node-modules" && dependenciesResolvable(dir)) return { needed: false, reason: "installed-above" };
  return { needed: true, reason: state.reason };
}

function logOf(job: Job): string[] {
  return job.run ? [...job.prelude, ...job.run.log()] : job.prelude;
}

function view(job: Job | undefined, since = 0): InstallView {
  if (!job) return { status: "none", manager: null, phase: null, text: "", logStart: 0, logLength: 0, log: [] };
  const lines = logOf(job);
  const logStart = Math.min(Math.max(0, since), lines.length);
  const step = job.status === "running" && job.run ? job.run.current() : null;
  return {
    status: job.status,
    manager: MANAGER_NAMES[job.manager],
    phase: step?.phase ?? job.phase,
    text: step?.text ?? job.text,
    ...(step?.done !== undefined ? { done: step.done } : {}),
    ...(step?.total !== undefined ? { total: step.total } : {}),
    ...(job.note ? { note: job.note } : {}),
    ...(job.failure ? { failure: job.failure } : {}),
    ...(job.warnings.length > 0 ? { warnings: job.warnings } : {}),
    ...(job.toolchain ? { toolchain: job.toolchain } : {}),
    logStart,
    logLength: lines.length,
    log: lines.slice(logStart),
  };
}

async function stop(job: Job): Promise<void> {
  if (job.status === "running") {
    job.cancelled = true;
    job.status = "cancelled";
    job.phase = "failed";
    job.text = CANCELLED.what;
    job.failure = CANCELLED;
  }
  // Fetching a missing manager cannot be interrupted (it ends by itself, in Inspa's own folder, and no install
  // follows it); the install can, with its whole process tree.
  job.stopAsking.abort();
  if (job.run) {
    await job.run.cancel();
    await job.ended;
  }
}

/** How often the AI is asked before Inspa gives up. */
const FIXES = 3;

/** Start an install. `after`: the attempt before it, which has to be over first. `failed`: how that one failed, for the AI to fix. */
function begin(dir: string, { after = Promise.resolve(), failed }: { after?: Promise<void> | undefined; failed?: TriedInstall } = {}): Job {
  const first = detectPackageManager(dir);
  const name = MANAGER_NAMES[first.name];
  const job: Job = {
    root: first.root,
    manager: first.name,
    status: "running",
    text: failed ? "Working out what went wrong" : "Getting ready",
    phase: "preparing",
    note: null,
    prelude: [],
    run: null,
    failure: null,
    warnings: [],
    toolchain: null,
    cancelled: false,
    stopAsking: new AbortController(),
    ended: Promise.resolve(),
  };
  const fail = (failure: NonNullable<Job["failure"]>) => {
    if (job.cancelled) return;
    job.status = "failed";
    job.phase = "failed";
    job.text = failure.what;
    job.failure = failure;
  };
  /** One install; answers why it failed, or null. */
  const install = async (): Promise<Job["failure"]> => {
    const pm = detectPackageManager(dir);
    // The project's Node and PATH: the designer's own when it fits the project, else the app's (runtime.ts).
    const chain = await projectToolchain(pm.root);
    const env = { ...process.env, ...chain.env };
    const tool = await ensurePackageManager(pm.name, {
      project: pm,
      env,
      nodeDir: chain.node ? path.dirname(chain.node.path) : null,
      // Only called when the manager is missing, or can't install this project, and is about to be fetched.
      onStep: () => {
        job.text = `Getting ${name}`;
        const why = chain.manager.path ? `the one on this computer (${chain.manager.version ?? "unknown"}) can't install it` : "it is not on this computer yet";
        job.note = `${name} is the tool this project installs its packages with, and ${why}. Inspa is downloading it into its own folder (${toolsDir()}). Nothing else on this computer is changed.`;
      },
    });
    job.prelude.push(...tool.log.map(scrubSecrets));
    if (!tool.ok) return { kind: tool.kind === "needs-node" ? "manager-missing" : tool.kind, what: tool.what, fix: tool.fix };
    if (job.cancelled) return CANCELLED;
    job.toolchain = { ...toolchainView(chain), managerVersion: tool.version ?? chain.manager.version };
    if (chain.node)
      job.prelude.push(`# Node.js ${chain.node.version ?? "?"} (${chain.node.source === "inspa" ? "Inspa's own" : "this computer's"}): ${chain.node.path}`);
    if (chain.note) job.prelude.push(`# ${chain.note}`);
    job.prelude.push(`# Installing with ${[name, tool.version, ...pm.flags].filter(Boolean).join(" ")} (${tool.bin}) in ${pm.root}`);
    job.text = "Getting ready";
    const run = runInstall({ dir: pm.root, pm: pm.name, bin: tool.bin, env: tool.env, flags: pm.flags });
    job.run = run;
    const result = await run.result;
    if (!result.ok) return { kind: result.cause.kind, what: result.cause.what, fix: result.cause.fix };
    job.warnings = result.warnings;
    job.text = result.summary;
    return null;
  };
  /** Install the way the AI says, until it works or it has no more to try. */
  const fixed = async (last: TriedInstall): Promise<Job["failure"]> => {
    const agent = editAgentOf(first.root);
    if (!agent?.planOpen) return { kind: "no-ai", what: "No AI is ready to fix this.", fix: "Connect one on the Agents page, then try again." };
    const tried: TriedInstall[] = [last];
    let keep: InstallFix | null = last.fix;
    const say = (line: string) => job.prelude.push(scrubSecrets(`# ${line}`));
    try {
      for (let n = 0; n < FIXES; n++) {
        job.text = "Working out what went wrong";
        const answer = await askForFix(agent, first, tried, job.stopAsking.signal);
        if (job.cancelled) return CANCELLED;
        say(`${agent.name}: ${answer.why}`);
        if (!answer.fix) return { kind: "needs-person", what: answer.why, fix: answer.person ?? "Show the details to a developer on the team." };
        job.note = answer.why;
        await saveInstallFix(first.root, first.name, answer.fix);
        const from = job.prelude.length;
        const failure = await install();
        if (!failure) {
          keep = answer.fix;
          return null;
        }
        if (job.cancelled) return CANCELLED;
        job.prelude.push(...(job.run?.log() ?? []));
        job.run = null;
        tried.push({ fix: answer.fix, failure, log: job.prelude.slice(from) });
      }
      const why = tried.at(-1)!.failure;
      return { ...why, what: `AI tried ${FIXES} ways to install the packages, and none worked. ${why.what}` };
    } finally {
      // A choice that didn't help must not follow the project around.
      if (keep === last.fix) await saveInstallFix(first.root, first.name, keep);
    }
  };
  job.ended = (async () => {
    await after;
    if (job.cancelled) return;
    const failure = failed ? await fixed(failed) : await install();
    if (failure) return fail(failure);
    if (job.cancelled) return;
    job.status = "done";
    job.phase = "done";
  })().catch((e: unknown) => {
    const why = e instanceof Error ? e.message : String(e);
    job.prelude.push(`error: ${scrubSecrets(why)}`);
    fail(
      failed
        ? { kind: "no-ai", what: `The AI could not answer: ${scrubSecrets(why)}`, fix: "Try again, or choose another one on the Agents page." }
        : { kind: "unknown", what: "The install could not be started.", fix: "Show the details to a developer on the team." },
    );
  });
  return job;
}

/** The job a request is about: the one of the folder's install root. */
function jobFor(launcher: LauncherContext, dir: string): { jobs: Map<string, Job>; root: string; job: Job | undefined } {
  const jobs = jobsOf(launcher);
  const root = detectPackageManager(dir).root;
  return { jobs, root, job: jobs.get(root) };
}

export const routes: LauncherRoute[] = [
  {
    method: "POST",
    path: "/api/launcher/install/check",
    async handle({ json, launcher }) {
      const dir = folderOf(((await json()) as { path?: unknown } | null)?.path);
      return { body: checkInstall(dir, jobsOf(launcher)) };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/install/start",
    async handle({ json, launcher }) {
      const dir = folderOf(((await json()) as { path?: unknown } | null)?.path);
      if (!isFolder(dir)) throw new InstallRequestError(422, `There is no folder at ${dir}.`);
      const { jobs, job } = jobFor(launcher, dir);
      if (job?.status === "running") return { body: view(job) };
      // A retry: whatever the last attempt started is gone before the next one begins.
      if (job) await stop(job);
      const next = begin(dir, { after: job?.ended });
      jobs.set(next.root, next);
      return { body: view(next) };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/install/fix",
    async handle({ json, launcher }) {
      const dir = folderOf(((await json()) as { path?: unknown } | null)?.path);
      const { jobs, job } = jobFor(launcher, dir);
      if (job?.status === "running") return { body: view(job) };
      if (job?.status !== "failed" || !job.failure) throw new InstallRequestError(409, "There is no failed install to fix.");
      const { flags, needs } = detectPackageManager(dir);
      const fix = needs.only || flags.length ? { version: needs.only, flags } : null;
      const next = begin(dir, { after: job.ended, failed: { fix, failure: job.failure, log: logOf(job) } });
      jobs.set(next.root, next);
      return { body: view(next) };
    },
  },
  {
    method: "GET",
    path: "/api/launcher/install/status",
    handle({ url, launcher }) {
      const dir = folderOf(url.searchParams.get("path"));
      const since = Number(url.searchParams.get("since") ?? 0);
      return { body: view(jobFor(launcher, dir).job, Number.isInteger(since) ? since : 0) };
    },
  },
  {
    method: "POST",
    path: "/api/launcher/install/cancel",
    async handle({ json, launcher }) {
      const dir = folderOf(((await json()) as { path?: unknown } | null)?.path);
      const { job } = jobFor(launcher, dir);
      if (job) await stop(job);
      return { body: view(job) };
    },
  },
];
