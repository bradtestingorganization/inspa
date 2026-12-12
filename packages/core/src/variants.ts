/**
 * Variants as branches: "give me 3 options" creates N git worktrees under
 * `<root>/.inspa/worktrees/` on branches `inspa/<slug>-a|b|c`, runs the
 * agent in each in parallel, commits each result, and starts a dev server per
 * worktree on a free port. `cleanupVariants` stops the servers and removes the
 * unpicked worktrees and branches.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { appendFile, copyFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { variantLetter } from "./agent/fake.js";
import type { AgentAdapter, AgentEvent, AgentUsage, EditTask } from "./agent/types.js";
import { OPEN_RUN_GUEST_REFUSAL, openRunUnsupported, planOpenRun, planScreens, sumUsage, type OpenPlan } from "@inspa/agents";
import { getFreePort, npmDevServer, type DevServerStarter, type RunningDevServer } from "./devserver.js";
import { applyHouseRules, readHouseRules, type HouseRules } from "./rules.js";
import { ensureScratchDir, SCRATCH_DIR } from "./scratch.js";
import { DEFAULT_MODEL } from "./settings.js";
import { fileContents, fileDiffs, headBaseline, type FileDiff } from "./edit/diff.js";
import { repoPaths, snapshotTree } from "./edit/git.js";
import { DRAFTS_PATH, isDraftName } from "./design-workspace.js";
import { applyStep, type Checkpoint, type CheckpointInput, type Session } from "./session/session.js";
import { captureOptionShots, clearStepShots, startStepShots, type OptionShotsOptions, type StepShotRunOptions } from "./session/shots.js";
import { checkDiff, type Finding } from "./guardrails/offSystem.js";
import type { BehaviourChange } from "./guardrails/visual-only.js";
import { behaviourChangeOf } from "./edit/behaviour.js";
import type { NeedsApproval } from "./edit/events.js";
import { holdBehaviourStep } from "./edit/hold-step.js";
import type { AskFirstRules } from "./controls.js";
import type { AskFirstVerdict, StepChangeSet } from "./guardrails/ask-first.js";
import { applyRules, checkRulesFor } from "./guardrails/rules.js";
import { slugify, variantCommitMessage } from "./naming.js";
import { outsideScope, type VariantDirection } from "./plan.js";
import { type CombinePick, combineInstruction } from "./variants-combine.js";
import { assertSourceAtCommit } from "./source-resolve.js";
import type { KeepRejectedOptionsResult } from "./draft-options.js";
import { keepRejectedVariants, type KeepInput } from "./variants-keep.js";
import type { OptionMetrics } from "@inspa/protocol";
import { bundleDelta, lcpDelta, optionMetrics, type BundleMeasurer, type LcpMeasurer } from "./variants-metrics.js";

export interface Variant {
  /** Stable id, e.g. `blue-header-a`. */
  id: string;
  /** Variant letter: `a`, `b`, `c`, … */
  letter: string;
  /** Git branch, e.g. `inspa/blue-header-a`. */
  branch: string;
  /** URL of this variant's dev server. */
  url: string;
  /** Absolute path of the git worktree. */
  worktree: string;
  /** Absolute path of the app root inside the worktree (where the dev server runs). */
  appDir: string;
  /** Branch (or commit, when HEAD is detached) the variants were created from. */
  baseRef: string;
  /**
   * Commit the variant branch starts from: HEAD, or the session's latest step when the
   * variants were made after "Continue with this option" (#208). Its diff to `branch` is
   * exactly what the agent changed.
   */
  baseCommit: string;
  /** Files the agent changed, relative to the app root. */
  changedFiles: string[];
  /** The agent's summary. */
  summary: string;
  /** One plain-language line (#334), shown before the summary. */
  headline?: string;
  /** The planned direction this variant was built from (#188), if any. */
  direction?: VariantDirection;
  /**
   * An option of an open run (#1308, OP-3): its own plan, made in its own sandbox: the screens (`*`: every one) and
   * files it changes. Its agent run is scoped to those files.
   */
  openPlan?: { screens: string[]; files: string[]; items: OpenPlan["items"] };
  /** What this option's agent run cost (#995), as the provider reported it. */
  usage?: AgentUsage;
  /** Retry (#444): which attempt at this option it is (2 = retried once). Omitted for a first run. */
  attempt?: number;
  /** More like this (#444): the letter of the option this one is a close variation of. */
  basedOn?: string;
  /** Combine (#472): letters of the options this one was combined from, e.g. `["b", "c"]`. */
  combinedFrom?: string[];
  /** Combine (#472), internal: the instruction it was built from, so a Retry of it gets the same one. */
  combinePrompt?: string;
  /**
   * More like this (#444), internal: the base option's patch and description this one started from,
   * so a Retry of it starts from the same code. Never sent to the browser.
   */
  seed?: { patch: Buffer; basedOn: NonNullable<EditTask["basedOn"]> };
  /** #524: the model the agent was asked to use (`default` = the provider's default), shown on the tile. */
  model?: string;
  /** #141: the adapter that made the option (`claude`, `openai`, `fake`, …), credited on the step a pick makes. */
  agent?: string;
  /** #524: how long the agent run took, in ms (worktree and dev server setup not included). */
  elapsedMs?: number;
  /** Changed files outside the selected component's files (#188): "also changed". */
  outsideScope: string[];
  /** Per-file diffs against the base commit (#188), like a single edit's. */
  diffs: FileDiff[];
  /** Off-system values this variant added (#117); undefined when the check couldn't run. */
  findings?: Finding[];
  /**
   * Visual only (#239): the option's change touches logic, as `guardrails/visual-only.ts` read its diff. A pick
   * carries it onto the session step, and a hand-off of the option flags it "Behaviour change". Absent: visual.
   */
  behaviourChange?: BehaviourChange;
  /**
   * Option metrics (#456, E15 › RN-13): on-system score, contrast and accessibility findings from the check pass on
   * the option's diff, and the bundle size change where the app could be built. Absent when the check couldn't run.
   */
  metrics?: OptionMetrics;
}

export interface CreateVariantsOptions {
  /** App root: where the dev server normally runs (inside a git repository). */
  root: string;
  /** Number of variants (1–26). */
  n: number;
  /** Branch slug; sanitized. `inspa/<slug>-a`, … If taken, `-2`, `-3`, … is appended. */
  slug: string;
  /** The edit task; `variant` / `variantCount` / `direction` are filled in per variant. */
  task: EditTask;
  /**
   * Planned directions (#188), one per variant (`directions[i]` → variant i). When
   * given, `n` must equal its length. Without them each run is told to be "a distinct take".
   */
  directions?: VariantDirection[];
  agent: AgentAdapter;
  /**
   * Commit to branch the variants from (#208: the session's latest step, so options of
   * an option build on it). Default: HEAD.
   */
  from?: string;
  /** Starts a dev server per worktree. Default: `npm run dev -- --port <p> --strictPort`. */
  startDevServer?: DevServerStarter;
  /** Option metrics (#456): measures the built app, for each option's `bundleDeltaBytes`. Unset: not measured. */
  measureBundle?: BundleMeasurer;
  /** Option metrics (#456): the production build's LCP, for each option's `lcpDeltaMs`. Unset: not measured. */
  measureLcp?: LcpMeasurer;
  /** Progress events, tagged with the variant id. */
  onEvent?: (variantId: string, event: AgentEvent) => void;
  signal?: AbortSignal;
}

/** Cleanup hooks for live variant sets (dev servers), keyed by variant id. */
const live = new Map<string, { root: string; branch: string; worktree: string; server?: RunningDevServer }>();

export class VariantError extends Error {
  override name = "VariantError";
}

function exec(cmd: string, args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) || (err && !stderr ? err.message : "") });
    });
  });
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await exec("git", args, cwd);
  if (r.code !== 0) throw new VariantError(`git ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

/** Untracked dirs a variant's dev server writes (Vite's cache lives in `node_modules/.vite`). */
const WORKTREE_EXCLUDES = ["node_modules/", ".vite/"];

/**
 * Make git ignore what a variant's dev server writes into its worktree (`node_modules/`, `.vite/`),
 * so handoff's clean-tree check doesn't refuse when the app repo has no `.gitignore` (#158, #288).
 * Writes the repo's `info/exclude` (local to this clone, never committed): never the user's `.gitignore`.
 */
export async function excludeDevServerDirs(worktree: string): Promise<void> {
  const file = (await linkedWorktreeExclude(worktree)) ?? path.resolve(worktree, await git(worktree, "rev-parse", "--git-path", "info/exclude"));
  let current = "";
  try {
    current = await readFile(file, "utf8");
  } catch {
    await mkdir(path.dirname(file), { recursive: true });
  }
  const have = new Set(current.split(/\r?\n/).map((l) => l.trim()));
  const missing = WORKTREE_EXCLUDES.filter((p) => !have.has(p));
  if (missing.length === 0) return;
  const sep = current && !current.endsWith("\n") ? "\n" : "";
  await appendFile(file, `${sep}# Added by Inspa: dev-server output in variant worktrees\n${missing.join("\n")}\n`);
}

/**
 * `info/exclude` of a linked worktree read straight from its `.git` file (`gitdir: …`) and that
 * dir's `commondir`, sparing a `git rev-parse --git-path` spawn per variant (#657). Undefined
 * when `worktree` isn't laid out that way; the caller then asks git.
 */
async function linkedWorktreeExclude(worktree: string): Promise<string | undefined> {
  try {
    const dotGit = (await readFile(path.join(worktree, ".git"), "utf8")).trim();
    if (!dotGit.startsWith("gitdir:")) return undefined;
    const gitdir = path.resolve(worktree, dotGit.slice("gitdir:".length).trim());
    const common = (await readFile(path.join(gitdir, "commondir"), "utf8")).trim();
    if (!common) return undefined;
    return path.join(path.resolve(gitdir, common), "info", "exclude");
  } catch {
    return undefined;
  }
}

/**
 * How many files in `root`'s repository have uncommitted changes (modified, staged, deleted or
 * untracked). Variants start from HEAD, so these changes are NOT in any variant or handoff (#192).
 * Drafts (`inspa/drafts/`, #28) don't count: every option gets them as they are.
 * Returns 0 when git can't tell (not a repo).
 */
export async function countUncommittedFiles(root: string): Promise<number> {
  const r = await exec("git", ["status", "--porcelain", "-z", "--untracked-files=normal"], path.resolve(root));
  if (r.code !== 0) return 0;
  // -z: "XY path\0", and a rename/copy adds its original path as one more \0-terminated field.
  const fields = r.stdout.split("\0");
  let n = 0;
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]!;
    if (f.length < 4) continue;
    if (f[0] === "R" || f[0] === "C") i++;
    const file = f.slice(3);
    if (file === ".inspa/" || file.startsWith(".inspa/") || file.includes("/.inspa/")) continue;
    // Drafts are copied into every option's worktree (seedDrafts), committed or not.
    if (file.startsWith(`${DRAFTS_PATH}/`) || file.includes(`/${DRAFTS_PATH}/`)) continue;
    n++;
  }
  return n;
}

/** The board/handoff note for {@link countUncommittedFiles}, or undefined when there are none. */
export function uncommittedNote(count: number, from: "head" | "session" = "head"): string | undefined {
  if (count <= 0) return undefined;
  const files = `${count} file${count === 1 ? "" : "s"}`;
  if (from === "session") return `Your hand edits in ${files} since the last step are not included (variants start from that step).`;
  return `Your uncommitted changes in ${files} are not included (variants start from HEAD).`;
}

/** `inspa/<slug>-<letter>` */
export function variantBranch(slug: string, index: number): string {
  return `inspa/${slug}-${variantLetter(index)}`;
}

async function branchExists(cwd: string, branch: string): Promise<boolean> {
  return (await exec("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], cwd)).code === 0;
}

async function removeWorktree(repo: string, worktree: string, branch: string | undefined): Promise<void> {
  // A successful `worktree remove` drops its own registration; prune only when the folder was
  // already gone or couldn't be removed through git (#657: one spawn fewer per worktree).
  const removed = existsSync(worktree) && (await exec("git", ["worktree", "remove", "--force", worktree], repo)).code === 0;
  if (!removed) {
    await rm(worktree, { recursive: true, force: true });
    await exec("git", ["worktree", "prune"], repo);
  }
  if (branch) await exec("git", ["branch", "-D", branch], repo);
}

/**
 * Create N variants in parallel. Returns the variants that succeeded; a failed
 * variant is cleaned up and reported through `onEvent`. Throws (after cleaning
 * up everything) if none succeed or the run is aborted.
 */
export async function createVariants(opts: CreateVariantsOptions): Promise<Variant[]> {
  const { n } = opts;
  if (!Number.isInteger(n) || n < 1 || n > 26) throw new VariantError(`n must be an integer from 1 to 26, got ${n}`);
  if (!opts.task.prompt?.trim()) throw new VariantError("task.prompt is required");
  if (opts.directions && opts.directions.length !== n) {
    throw new VariantError(`got ${opts.directions.length} directions for ${n} variants`);
  }
  const root = path.resolve(opts.root);
  const head = await git(root, "rev-parse", "--verify", `${opts.from ?? "HEAD"}^{commit}`);
  // Before a worktree or a branch exists: the options are made from this commit, so the element must be there as it was proven (#1422).
  assertSourceAtCommit(root, head, [opts.task.context.target, ...(opts.task.context.also ?? []).map((a) => a.target)]);
  const branchName = (await exec("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], root)).stdout.trim();
  const { ok, failures } = await buildVariants({
    root,
    slug: opts.slug,
    slots: Array.from({ length: n }, (_, i) => ({ index: i, ...(opts.directions?.[i] ? { direction: opts.directions[i] } : {}) })),
    variantCount: n,
    head,
    baseRef: branchName || head,
    task: opts.task,
    agent: opts.agent,
    ...(opts.startDevServer ? { startDevServer: opts.startDevServer } : {}),
    ...(opts.measureBundle ? { measureBundle: opts.measureBundle } : {}),
    ...(opts.measureLcp ? { measureLcp: opts.measureLcp } : {}),
    ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (ok.length === 0 || opts.signal?.aborted) {
    await cleanupVariants({ root, variants: ok });
    throw new VariantError(opts.signal?.aborted ? "Variant run aborted" : `All variants failed:\n${failures.join("\n")}`);
  }
  return ok;
}

/** One option to build: its position in the set (its letter) and what to tell the agent. */
interface Slot {
  index: number;
  direction?: VariantDirection;
  /** Retry (#444): 2 for the first retry, … */
  attempt?: number;
}

interface BuildOptions {
  root: string;
  slug: string;
  slots: Slot[];
  /** Size of the whole set (what each run is told: "option B of 3"). */
  variantCount: number;
  /** Commit the worktrees start from (the variants' `baseCommit`). */
  head: string;
  baseRef: string;
  task: EditTask;
  agent: AgentAdapter;
  /** More like this (#444): a patch applied (uncommitted) to every worktree before the agent runs. */
  seed?: Buffer;
  /** Combine (#472): the source options' letters, stored on the new variant. */
  combinedFrom?: string[];
  /** The prompt the commit message is made from. Default: `task.prompt`. */
  commitPrompt?: string;
  startDevServer?: DevServerStarter;
  /** Option metrics (#456): measures the built app, for each option's `bundleDeltaBytes`. Unset: not measured. */
  measureBundle?: BundleMeasurer;
  /** Option metrics (#456): the production build's LCP, for each option's `lcpDeltaMs`. Unset: not measured. */
  measureLcp?: LcpMeasurer;
  onEvent?: (variantId: string, event: AgentEvent) => void;
  signal?: AbortSignal;
}

/**
 * The worktree / agent run / commit / dev server pipeline behind {@link createVariants} and
 * the board's Retry / More like this (#444). Failed slots are cleaned up and listed in `failures`;
 * never throws for a failed run (it throws, after cleaning up, when a worktree can't be made).
 */
async function buildVariants(opts: BuildOptions): Promise<{ ok: Variant[]; failures: string[] }> {
  const { agent, root, head } = opts;
  const start = opts.startDevServer ?? npmDevServer();

  // Ask git for root's path inside the repo (e.g. `apps/web`). Don't use path.relative against
  // --show-toplevel: on Windows git returns the long path while tmpdir/cwd may be 8.3 short names.
  const relRoot = (
    await repoPaths(root).catch((e: unknown) => {
      throw new VariantError(`git rev-parse --show-prefix failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    })
  ).prefix.replace(/\/+$/, "");
  // `.inspa/.gitignore` (`*`) keeps worktrees out of `git status` without touching the user's files.
  await ensureScratchDir(root);

  // Pick a slug whose branches are all free.
  const base = slugify(opts.slug);
  let slug = base;
  for (let k = 2; ; k++) {
    const taken = await Promise.all(opts.slots.map((s) => branchExists(root, variantBranch(slug, s.index))));
    if (!taken.some(Boolean)) break;
    slug = `${base}-${k}`;
  }

  const worktreesDir = path.join(root, SCRATCH_DIR, "worktrees");
  await mkdir(worktreesDir, { recursive: true });

  // Worktrees are created one at a time (git locks the repo while adding).
  const made: { id: string; letter: string; branch: string; worktree: string; appDir: string; slot: Slot; base: string }[] = [];
  const identity = (await exec("git", ["config", "user.email"], root)).stdout.trim() ? [] : ["-c", "user.name=Inspa", "-c", "user.email=inspa@localhost"];
  try {
    for (const slot of opts.slots) {
      const letter = variantLetter(slot.index);
      const id = `${slug}-${letter}`;
      const branch = variantBranch(slug, slot.index);
      const worktree = path.join(worktreesDir, id);
      if (existsSync(worktree)) await removeWorktree(root, worktree, undefined);
      await git(root, "worktree", "add", "-b", branch, worktree, head);
      const appDir = relRoot ? path.join(worktree, relRoot) : worktree;
      made.push({ id, letter, branch, worktree, appDir, slot, base: head });
      await excludeDevServerDirs(worktree);
      made[made.length - 1]!.base = await seedDrafts(root, appDir, worktree, identity, head);
      if (opts.seed?.length) await applyPatch(worktree, opts.seed);
    }
  } catch (e) {
    await Promise.all(made.map((m) => removeWorktree(root, m.worktree, m.branch)));
    throw e;
  }
  // Option metrics (#456): the app's built size at the set's base commit, measured once while the agents run.
  // LCP (#456) is measured one app at a time: loads that share the machine with another build would skew each other.
  let lcpQueue: Promise<unknown> = Promise.resolve();
  const measureLcp = opts.measureLcp
    ? (appDir: string): Promise<number | undefined> => {
        const run = lcpQueue.then(() => opts.measureLcp!(appDir, opts.signal)).catch(() => undefined);
        lcpQueue = run;
        return run;
      }
    : undefined;
  const baseMeasure =
    opts.measureBundle || measureLcp
      ? await measureBase(root, worktreesDir, slug, relRoot, head, { bundle: opts.measureBundle, lcp: measureLcp }, opts.signal)
      : undefined;
  const baseBytes = opts.measureBundle ? baseMeasure?.bytes : undefined;
  const baseLcp = measureLcp ? baseMeasure?.lcpMs : undefined;

  // House rules (#1380): every option's prompt carries the project's `.inspa/rules.md`.
  const houseRules = readHouseRules(root);
  const results = await Promise.allSettled(
    made.map(async (m): Promise<Variant> => {
      const onEvent = (event: AgentEvent) => opts.onEvent?.(m.id, event);
      const { direction, attempt } = m.slot;
      const started = Date.now();
      let task: EditTask = {
        ...opts.task,
        ...(houseRules && opts.task.rules === undefined ? { rules: houseRules.text } : {}),
        variant: m.slot.index,
        variantCount: opts.variantCount,
        ...(direction ? { direction } : {}),
        ...(attempt && attempt > 1 ? { attempt } : {}),
      };
      // Open run (#1308, OP-3): each option plans in its own sandbox first, then edits only its plan's files.
      if (task.openRun) {
        const planOpen = agent.planOpen?.bind(agent);
        if (task.sandbox) throw new VariantError(OPEN_RUN_GUEST_REFUSAL);
        if (!task.openRun.plan && !planOpen) throw new VariantError(openRunUnsupported(agent.name));
        const planning = task;
        task = await planOpenRun(
          planning,
          (prompt) => planOpen!(planning, prompt, { cwd: m.appDir, ...(opts.signal ? { signal: opts.signal } : {}) }),
          (plan) => onEvent({ type: "status", message: `Plan: ${plan.items.map((i) => i.file).join(", ")}` }),
        );
      }
      const result = await agent.run(task, { cwd: m.appDir, signal: opts.signal, onEvent });
      const openPlan = task.openRun?.plan;
      const elapsedMs = Date.now() - started;
      // An open option is described against its own plan (its first file), not the entry it was anchored on.
      const report = await describeChanges(m.appDir, result.changedFiles, task, direction, houseRules);
      // Drafts (#28) are committed files in `inspa/drafts/`, so this stages the agent's edits to them too.
      await git(m.worktree, "add", "-A");
      const staged = (await exec("git", ["diff", "--cached", "--quiet"], m.worktree)).code !== 0;
      if (staged) {
        const message = variantCommitMessage(opts.commitPrompt ?? opts.task.prompt, m.letter);
        await git(m.worktree, ...identity, "commit", "--no-verify", "-m", message);
      }
      if (opts.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      // The option's built size is measured while its dev server starts (it builds into a temp folder, not the worktree).
      const optionBytes = opts.measureBundle && baseBytes ? opts.measureBundle(m.appDir, opts.signal).catch(() => undefined) : undefined;
      const optionLcp = measureLcp && baseLcp ? measureLcp(m.appDir) : undefined;
      const port = await getFreePort();
      onEvent({ type: "status", message: `Starting dev server on port ${port}` });
      const server = await start({ cwd: m.appDir, port });
      live.set(m.id, { root, branch: m.branch, worktree: m.worktree, server });
      const bundleDeltaBytes = optionBytes ? bundleDelta(await optionBytes, await baseBytes) : undefined;
      const lcpDeltaMs = optionLcp ? lcpDelta(await optionLcp, await baseLcp) : undefined;
      const metrics = report.metrics
        ? { ...report.metrics, ...(bundleDeltaBytes !== undefined ? { bundleDeltaBytes } : {}), ...(lcpDeltaMs !== undefined ? { lcpDeltaMs } : {}) }
        : undefined;
      return {
        id: m.id,
        letter: m.letter,
        branch: m.branch,
        url: server.url,
        worktree: m.worktree,
        appDir: m.appDir,
        baseRef: opts.baseRef,
        baseCommit: m.base,
        changedFiles: report.files,
        summary: result.summary,
        ...(result.headline ? { headline: result.headline } : {}),
        ...(result.usage ? { usage: result.usage } : {}),
        ...(direction ? { direction } : {}),
        ...(openPlan ? { openPlan: { screens: planScreens(openPlan), files: [...new Set(openPlan.items.map((i) => i.file))], items: openPlan.items } } : {}),
        ...(attempt && attempt > 1 ? { attempt } : {}),
        ...(opts.task.basedOn ? { basedOn: opts.task.basedOn.letter } : {}),
        ...(opts.combinedFrom ? { combinedFrom: opts.combinedFrom, combinePrompt: opts.task.prompt } : {}),
        ...(opts.task.basedOn && opts.seed ? { seed: { patch: opts.seed, basedOn: opts.task.basedOn } } : {}),
        outsideScope: report.outsideScope,
        diffs: report.diffs,
        ...(report.findings ? { findings: report.findings } : {}),
        ...(report.behaviourChange ? { behaviourChange: report.behaviourChange } : {}),
        ...(metrics ? { metrics } : {}),
        model: agent.model ?? DEFAULT_MODEL,
        agent: agent.name,
        elapsedMs,
      };
    }),
  );

  const ok: Variant[] = [];
  const failures: string[] = [];
  const failed: typeof made = [];
  for (const [i, r] of results.entries()) {
    const m = made[i]!;
    if (r.status === "fulfilled") {
      ok.push(r.value);
    } else {
      const message = r.reason instanceof Error ? r.reason.message : String(r.reason);
      failures.push(`${m.id}: ${message}`);
      failed.push(m);
      opts.onEvent?.(m.id, { type: "status", message: `Variant failed: ${message}` });
    }
  }
  await cleanupVariants({ root, variants: failed });
  // The base build removes its own worktree when it is done: never leave it behind.
  await baseMeasure?.done;
  return { ok, failures };
}

/**
 * Option metrics (#456): a detached worktree at the set's base commit (`<slug>-base`, next to the options'), whose app
 * is measured (built size and LCP) and then removed. The worktree is added before this returns (git locks the repo
 * while adding); `bytes` and `lcpMs` settle once both are measured and the worktree is gone (`done`). Never rejects:
 * undefined when unmeasured.
 */
async function measureBase(
  root: string,
  worktreesDir: string,
  slug: string,
  relRoot: string,
  head: string,
  measure: { bundle?: BundleMeasurer | undefined; lcp?: ((appDir: string) => Promise<number | undefined>) | undefined },
  signal?: AbortSignal,
): Promise<{ bytes: Promise<number | undefined>; lcpMs: Promise<number | undefined>; done: Promise<unknown> }> {
  const none = Promise.resolve(undefined);
  const worktree = path.join(worktreesDir, `${slug}-base`);
  try {
    if (existsSync(worktree)) await removeWorktree(root, worktree, undefined);
    await git(root, "worktree", "add", "--detach", worktree, head);
  } catch {
    return { bytes: none, lcpMs: none, done: none };
  }
  const appDir = relRoot ? path.join(worktree, relRoot) : worktree;
  const bytes = measure.bundle ? measure.bundle(appDir, signal).catch(() => undefined) : none;
  const lcpMs = measure.lcp ? measure.lcp(appDir).catch(() => undefined) : none;
  const done = Promise.all([bytes, lcpMs]).finally(() => removeWorktree(root, worktree, undefined).catch(() => undefined));
  return { bytes: done.then(() => bytes), lcpMs: done.then(() => lcpMs), done };
}

/**
 * The files of each draft in `appDir`'s `inspa/drafts/` (#28), root-relative and sorted: the
 * takes, a proposal's component and sidecar, `intent.md`. Sub-folders (`shots/`) are left out.
 */
async function draftFiles(appDir: string): Promise<string[]> {
  const top = path.join(appDir, DRAFTS_PATH);
  const out: string[] = [];
  for (const d of await readdir(top, { withFileTypes: true }).catch(() => [])) {
    if (!d.isDirectory() || !isDraftName(d.name)) continue;
    for (const f of await readdir(path.join(top, d.name), { withFileTypes: true }).catch(() => [])) {
      if (f.isFile()) out.push(`${DRAFTS_PATH}/${d.name}/${f.name}`);
    }
  }
  return out.sort();
}

/**
 * Drafts (#28) are committed, but a new or edited one is often not committed yet, and a worktree
 * made from `head` would then have nothing (or the old take) to serve at `/__inspa/proto/<slug>`.
 * Copy the main tree's drafts into the option's worktree and commit them there, so the option's
 * own commit (and its patch from the returned base commit) holds only the agent's change to them.
 * Returns the worktree's HEAD after that: the option's `baseCommit` (`head`, the commit the
 * worktree was made at, when no draft differs from it: no `rev-parse` spawn, #657).
 */
async function seedDrafts(root: string, appDir: string, worktree: string, identity: string[], head: string): Promise<string> {
  const files = await draftFiles(root);
  if (files.length === 0) return head;
  for (const f of files) {
    await mkdir(path.dirname(path.join(appDir, f)), { recursive: true });
    await copyFile(path.join(root, f), path.join(appDir, f));
  }
  // A team that keeps drafts local only (#28) ignores `inspa/drafts`: then `add` refuses, and the copies are
  // still there for the dev server to serve, just not in the option's commits.
  await exec("git", ["add", "-A", "--", DRAFTS_PATH], appDir);
  const staged = (await exec("git", ["diff", "--cached", "--quiet"], worktree)).code !== 0;
  if (!staged) return head;
  await git(worktree, ...identity, "commit", "--no-verify", "-q", "-m", "Inspa: drafts");
  return (await git(worktree, "rev-parse", "HEAD")).trim();
}

/** `git apply` a binary patch (repo-top-relative paths) to a worktree, uncommitted. */
function applyPatch(worktree: string, patch: Buffer): Promise<void> {
  return new Promise((done, fail) => {
    const child = execFile(
      "git",
      ["apply", "--binary", "--whitespace=nowarn", "-"],
      { cwd: worktree, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (err, _stdout, stderr) => (err ? fail(new VariantError(`Couldn't start from the option's changes: ${String(stderr).trim() || err.message}`)) : done()),
    );
    child.stdin?.end(patch);
  });
}

/**
 * What a variant run changed, read from its (clean before the run) worktree: every
 * dirty file under the app root, its diff against HEAD, the guardrail findings, and
 * the files outside the selected component. Diffs and findings are best effort.
 */
export async function describeChanges(
  appDir: string,
  reported: string[],
  task: EditTask,
  direction?: VariantDirection,
  /** House rules (#1380): values they allow are not findings. */
  houseRules?: HouseRules,
): Promise<{
  files: string[];
  diffs: FileDiff[];
  findings?: Finding[];
  behaviourChange?: BehaviourChange;
  metrics?: OptionMetrics;
  outsideScope: string[];
}> {
  let files = [...reported];
  try {
    files = [...new Set([...(await snapshotTree(appDir)).keys(), ...reported])].sort();
  } catch {
    // keep what the agent reported
  }
  let diffs: FileDiff[] = [];
  let findings: Finding[] | undefined;
  let behaviourChange: BehaviourChange | undefined;
  let metrics: OptionMetrics | undefined;
  try {
    // The worktree was clean before the run, so every file's pre-edit state is HEAD: read it once
    // for both the diffs and the guardrail check (#657), not once each.
    const base = await headBaseline(appDir, files);
    diffs = await fileDiffs(appDir, files, base);
    const { before, after } = await fileContents(appDir, files, base);
    try {
      // Visual only (#239), read as the edit runner reads a step (`edit/behaviour.ts`).
      behaviourChange = behaviourChangeOf(appDir, files, { before, after });
    } catch {
      behaviourChange = undefined; // advice like the check below: never fail the variant over it
    }
    findings = applyRules(applyHouseRules(checkDiff({ before, after, ...(task.context.tokens ? { tokens: task.context.tokens } : {}) }), houseRules), {
      contents: after,
      rules: checkRulesFor(appDir),
    }).findings;
    try {
      // Option metrics (#456, E15 › RN-13): the check pass on the option's change, never the agent's own numbers.
      metrics = await optionMetrics({
        root: appDir,
        files,
        before,
        after,
        findings,
        ...(task.context.tokens ? { tokens: task.context.tokens } : {}),
        ...(task.components?.length ? { components: task.components } : {}),
      });
    } catch {
      metrics = undefined; // advice like the findings: never fail the variant over it
    }
  } catch {
    // a nicety: never fail the variant over it
  }
  return {
    files,
    diffs,
    ...(findings ? { findings } : {}),
    ...(behaviourChange ? { behaviourChange } : {}),
    ...(metrics ? { metrics } : {}),
    outsideScope: outsideScope(files, task.context, direction),
  };
}

export interface CleanupOptions {
  root: string;
  variants: Pick<Variant, "id" | "branch" | "worktree">[];
  /** Id of the picked variant: its branch is kept (its worktree and server are still removed). */
  keep?: string;
}

/**
 * Stop every variant's dev server, remove every worktree, and delete every
 * branch except the picked one. Never throws; safe to call twice.
 */
export async function cleanupVariants(opts: CleanupOptions): Promise<void> {
  const root = path.resolve(opts.root);
  await Promise.all(
    opts.variants.map(async (v) => {
      const entry = live.get(v.id);
      live.delete(v.id);
      await entry?.server?.stop().catch(() => undefined);
    }),
  );
  for (const v of opts.variants) {
    await removeWorktree(root, v.worktree, v.id === opts.keep ? undefined : v.branch).catch(() => undefined);
  }
}

/** Clean up every live variant (all of them unpicked). Used on Ctrl+C. */
export async function cleanupAllVariants(): Promise<void> {
  const byRoot = new Map<string, { id: string; branch: string; worktree: string }[]>();
  for (const [id, e] of live) {
    const list = byRoot.get(e.root) ?? [];
    list.push({ id, branch: e.branch, worktree: e.worktree });
    byRoot.set(e.root, list);
  }
  await Promise.all([...byRoot].map(([root, variants]) => cleanupVariants({ root, variants })));
}

/** Ids of variants whose dev servers are currently running. */
export function liveVariantIds(): string[] {
  return [...live.keys()];
}

interface SignalTarget {
  once(event: NodeJS.Signals, listener: () => void): unknown;
  off(event: NodeJS.Signals, listener: () => void): unknown;
}

/**
 * On SIGINT / SIGTERM (Ctrl+C), clean up all live variants, then call `exit`
 * (default `process.exit(130)`). Returns a function that removes the handlers.
 */
export function cleanupVariantsOnSignal(target: SignalTarget = process, exit: (code: number) => void = (code) => process.exit(code)): () => void {
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM"];
  const handler = () => {
    remove();
    void cleanupAllVariants().finally(() => exit(130));
  };
  const remove = () => signals.forEach((s) => target.off(s, handler));
  signals.forEach((s) => target.once(s, handler));
  return remove;
}

/**
 * The variant's change as a binary patch (`git diff baseCommit..branch`), limited to the
 * app root, with repo-top-relative paths (what {@link applyStep} takes).
 */
export async function variantPatch(root: string, v: Pick<Variant, "baseCommit" | "branch">): Promise<Buffer> {
  return new Promise((done, fail) => {
    execFile(
      "git",
      ["diff", "--binary", "--no-renames", "--no-color", "--no-ext-diff", v.baseCommit, `refs/heads/${v.branch}`, "--", "."],
      { cwd: path.resolve(root), encoding: "buffer", maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => (err ? fail(new VariantError(`git diff for ${v.branch} failed: ${String(stderr).trim() || err.message}`)) : done(stdout)),
    );
  });
}

export interface ContinueOptions {
  /** The design session the option becomes a step of (its root is the app root). */
  session: Session;
  /** The option to continue with. */
  variant: Variant;
  /** Every live variant of the set (all are cleaned up on success, including the picked one). */
  variants: (Pick<Variant, "id" | "branch" | "worktree"> &
    Partial<Pick<Variant, "letter" | "url" | "summary" | "headline" | "direction" | "usage" | "baseCommit" | "combinedFrom">>)[];
  /** The prompt that made the options. */
  prompt: string;
  /** Source location / component the options targeted. */
  src?: string;
  component?: string;
  /**
   * Review packet (#671): screenshot every option (those with a `letter` and `url`) into the
   * new step's shots before they are removed, so `inspa share` can show all of them.
   * Best effort: a failure never fails the pick. Unset: no option shots.
   */
  shots?: Pick<OptionShotsOptions, "screenshot" | "browserStatus" | "timeoutMs">;
  /**
   * Before / after (#1369): also shoot the main app (`url`) before the option is applied and after,
   * like a prompt step, so a picked option has its two thumbnails in Changes. The before shot is
   * taken first and waited for (a pick is a click, and the main app still shows the old state);
   * the after shot is handed to `onStepShots` and taken in the background. Best effort.
   */
  stepShots?: Omit<StepShotRunOptions, "session" | "step" | "dirty" | "baseSha">;
  /** The after shot being taken, with its step: for whoever lists the session's shots. */
  onStepShots?: (after: Promise<unknown>, step: number) => void;
  /** #141: the vote that picked this option, when the Cloud vote attached one; kept on the step. */
  vote?: CheckpointInput["vote"];
  /**
   * Flow-level options (#258, P1-2; master doc › Decisions › "Losing options"): keep the options that lost
   * as explore drafts on `refs/inspa/explore/<session>`, marked Rejected with the reasons given, and the
   * pick's intent record (every take and why it lost) on the same ref (`keepRejectedOptions`). They are
   * read from the option branches before those are removed. Nothing is written to the working tree, the
   * pick's step or the session branch, so a hand-off never carries them. Which options a mix keeps is
   * drafts' rule (`keepRejectedOptions`). Best effort: the pick has already happened, so a failure is
   * handed to `done`, never thrown.
   */
  keepRejected?: {
    name: string;
    why?: string;
    /** What the pick was judged on (E15 › RN-13), kept in the pick's record (#686). */
    criteria?: string[];
    /** The votes cast, by option letter, each with an optional reason (E15 › RN-13 "A vote"). */
    votes?: KeepInput["votes"];
    /** Why each losing option lost, by option letter. */
    rejected?: Record<string, string>;
    /** The screen the options were made on (DX-8): the losers' explore pile sits on its frame. */
    parent?: KeepInput["parent"];
    done?: (kept: KeepRejectedOptionsResult | undefined, error?: unknown) => void;
  };
}

/** `Option B (Bold)`. */
export function optionLabel(v: Pick<Variant, "letter"> & Partial<Pick<Variant, "direction">>): string {
  return `Option ${v.letter.toUpperCase()}${v.direction?.name ? ` (${v.direction.name})` : ""}`;
}

/**
 * "Continue with this option" (#208): apply the option's diff into the main working
 * tree as a `variant` step of the session (3-way, refusing cleanly on conflict: see
 * {@link applyStep}), then stop every option's dev server and remove all their worktrees
 * and branches. On conflict it throws `SessionConflictError` and keeps the options live,
 * so the designer can still pick another one or hand this one off.
 */
export async function continueWithVariant(opts: ContinueOptions): Promise<Checkpoint> {
  const { session, variant } = opts;
  const patch = await variantPatch(session.root, variant);
  const stepRun = opts.stepShots ? startStepShots({ session, step: session.cur + 1, ...opts.stepShots }) : undefined;
  await stepRun?.before;
  const cp = await applyStep(session, patch, optionStep(opts)).catch((e: unknown) => {
    void stepRun?.abandon(); // no step: its before shot goes too
    throw e;
  });
  if (opts.keepRejected) {
    const { name, why, criteria, votes, rejected, parent, done } = opts.keepRejected;
    let kept: KeepRejectedOptionsResult | undefined;
    let error: unknown;
    try {
      // The losers go on the session's explore ref, never into the working tree or this step (#258). The pick's
      // record carries the decision (#686): the criteria, the votes, when, and the step it made (`cp`'s, now `cur`).
      kept = await keepRejectedVariants(session.root, variant, opts.variants, {
        session: session.id,
        name,
        prompt: opts.prompt,
        ...(why ? { why } : {}),
        ...(criteria?.length ? { criteria } : {}),
        ...(votes?.length ? { votes } : {}),
        ...(rejected && Object.keys(rejected).length ? { rejected } : {}),
        ...(parent ? { parent } : {}),
        at: new Date().toISOString(),
        step: session.cur,
      });
    } catch (e) {
      error = e;
    }
    done?.(kept, ...(error === undefined ? [] : [error]));
  }
  if (opts.shots) {
    try {
      // With step shots the manifest already holds this step's before side: keep it.
      if (!stepRun) await clearStepShots(session, session.cur);
      await captureOptionShots({
        session,
        step: session.cur,
        sha: cp.sha,
        options: opts.variants
          .filter((v): v is typeof v & { letter: string; url: string } => !!v.letter && !!v.url)
          .map((v) => ({
            letter: v.letter,
            label: optionLabel({ letter: v.letter, ...(v.direction ? { direction: v.direction } : {}) }),
            ...(v.headline || v.summary ? { summary: (v.headline || v.summary)! } : {}),
            ...(v.id === variant.id ? { picked: true } : {}),
            url: v.url,
          })),
        ...opts.shots,
      });
    } catch {
      /* best effort: the pick already happened */
    }
  }
  if (stepRun) {
    const after = stepRun.after(cp.sha);
    opts.onStepShots?.(after, session.cur);
  }
  await cleanupVariants({ root: session.root, variants: opts.variants });
  return cp;
}

/** The `variant` step a picked option becomes (#208), for {@link continueWithVariant} and {@link holdOption}. */
function optionStep(opts: Pick<ContinueOptions, "variant" | "variants" | "prompt" | "src" | "component" | "vote">): CheckpointInput & { kind: "variant" } {
  const { variant } = opts;
  // #995: the step records what the whole set of options cost (every option's run, summed).
  const usage = sumUsage(opts.variants.some((v) => v.usage) ? opts.variants.map((v) => v.usage) : [variant.usage]);
  return {
    kind: "variant",
    prompt: opts.prompt,
    summary: `option ${variant.letter.toUpperCase()}${variant.direction?.name ? ` (${variant.direction.name})` : ""}`,
    ...(opts.src ? { src: opts.src } : {}),
    ...(opts.component ? { component: opts.component } : {}),
    ...(variant.model ? { model: variant.model } : {}),
    ...(variant.agent ? { author: { agent: variant.agent, ...(variant.usage?.model ? { model: variant.usage.model } : {}) } } : {}),
    ...(opts.vote ? { vote: opts.vote } : {}),
    ...(variant.elapsedMs !== undefined ? { elapsedMs: variant.elapsedMs } : {}),
    ...(usage ? { usage } : {}),
    // Visual only (#239): a picked option that changes logic keeps its flag on the step, so the session hand-off names it.
    ...(variant.behaviourChange ? { behaviourChange: { reasons: [...variant.behaviourChange.reasons] } } : {}),
  };
}

export interface HoldOptionOptions extends Pick<ContinueOptions, "session" | "variant" | "variants" | "prompt" | "src" | "component" | "vote"> {
  /** The designer's ask-first rules (`readAgentControls(root).approval`). */
  rules: AskFirstRules;
  /** Why it is held and what it changes (`optionAskFirst`, `edit/hold-step.ts`); `verdict.needsApproval` must be true. */
  verdict: AskFirstVerdict;
  change: StepChangeSet;
}

/**
 * Ask first (#142, #848) and Visual only (#239): a picked option the ask-first rules stop (`optionAskFirst`: more than
 * `maxFiles` files, a new dependency, a changed locked element, or a change to behaviour with Visual only on) is held
 * for approval (`edit/hold-step.ts`) instead of applied. The files and the session are not touched; approved
 * (`POST /api/runs/approve`), it lands as the `variant` step {@link continueWithVariant} would have made, with its
 * flag. Every option is then removed, as after a pick. On conflict it throws `SessionConflictError`, holds nothing
 * and keeps the options live.
 */
export async function holdOption(opts: HoldOptionOptions): Promise<NeedsApproval> {
  const { session, variant } = opts;
  if (!opts.verdict.needsApproval) throw new Error("Only an option the ask-first rules stop is held.");
  const patch = await variantPatch(session.root, variant);
  const held = await holdBehaviourStep({
    root: session.root,
    patch,
    files: variant.changedFiles,
    step: optionStep(opts),
    verdict: opts.verdict,
    change: opts.change,
    rules: opts.rules,
    idPrefix: "pick",
  });
  await cleanupVariants({ root: session.root, variants: opts.variants });
  return held;
}

export interface RegenerateOptions {
  /** App root (where the variants were created from). */
  root: string;
  /** The live set, in board order. */
  variants: Variant[];
  /** The option to retry (`regenerateVariant`) or to make more like (`moreLikeVariant`). */
  id: string;
  /** The task that made the set (prompt + context); per-option fields are filled in. */
  task: EditTask;
  agent: AgentAdapter;
  startDevServer?: DevServerStarter;
  /** Option metrics (#456): measures the built app, for each option's `bundleDeltaBytes`. Unset: not measured. */
  measureBundle?: BundleMeasurer;
  /** Option metrics (#456): the production build's LCP, for each option's `lcpDeltaMs`. Unset: not measured. */
  measureLcp?: LcpMeasurer;
  onEvent?: (variantId: string, event: AgentEvent) => void;
  signal?: AbortSignal;
}

export interface RegenerateResult {
  /** The new set, in the same board order (replaced tiles in their old places). */
  variants: Variant[];
  /** Old id → new id of every tile that was replaced. */
  replaced: Record<string, string>;
  /** Tiles that couldn't be replaced (they stay as they were), as `<id>: <reason>`. */
  failures: string[];
}

/** The slug part of a variant's id (`bolder-header` of `bolder-header-b`), without an earlier retry/more suffix. */
function setSlug(v: Pick<Variant, "id" | "letter">, suffix: RegExp): string {
  const slug = v.id.endsWith(`-${v.letter}`) ? v.id.slice(0, -(v.letter.length + 1)) : v.id;
  return slug.replace(suffix, "") || "option";
}

function indexOfLetter(letter: string): number {
  let n = 0;
  for (const c of letter.toLowerCase()) n = n * 26 + (c.charCodeAt(0) - 96);
  return n - 1;
}

function findVariant(opts: RegenerateOptions): Variant {
  if (!opts.task.prompt?.trim()) throw new VariantError("task.prompt is required");
  const v = opts.variants.find((x) => x.id === opts.id);
  if (!v) throw new VariantError(`No live variant "${opts.id}"`);
  return v;
}

/**
 * **Retry** (#444): regenerate one option with the same direction, from the same base commit,
 * on a new branch/worktree/dev server (`inspa/<slug>-retry-<letter>`). Only when the new run
 * succeeds is the old option's worktree, branch and dev server removed; the other options are
 * never touched. On failure it throws and the old option stays live.
 */
export async function regenerateVariant(opts: RegenerateOptions): Promise<RegenerateResult> {
  const old = findVariant(opts);
  const root = path.resolve(opts.root);
  const { ok, failures } = await buildVariants({
    root,
    slug: `${setSlug(old, /-(retry|like-[a-z]+)(-\d+)?$/)}-retry`,
    slots: [{ index: indexOfLetter(old.letter), ...(old.direction ? { direction: old.direction } : {}), attempt: (old.attempt ?? 1) + 1 }],
    variantCount: opts.variants.length,
    head: old.baseCommit,
    baseRef: old.baseRef,
    // A "more like" option is retried from the same base option's code.
    task: old.seed ? { ...opts.task, basedOn: old.seed.basedOn } : old.combinePrompt ? { ...opts.task, prompt: old.combinePrompt } : opts.task,
    ...(old.combinedFrom ? { combinedFrom: old.combinedFrom, commitPrompt: opts.task.prompt } : {}),
    agent: opts.agent,
    ...(old.seed ? { seed: old.seed.patch } : {}),
    ...(opts.startDevServer ? { startDevServer: opts.startDevServer } : {}),
    ...(opts.measureBundle ? { measureBundle: opts.measureBundle } : {}),
    ...(opts.measureLcp ? { measureLcp: opts.measureLcp } : {}),
    ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const fresh = ok[0];
  if (!fresh || opts.signal?.aborted) {
    if (fresh) await cleanupVariants({ root, variants: [fresh] });
    throw new VariantError(opts.signal?.aborted ? "Retry aborted" : `Retry of option ${old.letter.toUpperCase()} failed: ${failures.join("; ")}`);
  }
  await cleanupVariants({ root, variants: [old] });
  return {
    variants: opts.variants.map((v) => (v.id === old.id ? fresh : v)),
    replaced: { [old.id]: fresh.id },
    failures: [],
  };
}

/**
 * **More like this** (#444): keep option `id` and replace every other option with a new one
 * that starts from its code (its diff applied on the same base commit) and explores a close
 * variation of it. Each replaced option keeps its letter; its old worktree, branch and dev
 * server are removed once its replacement is live. A replacement that fails leaves the old
 * option in place (listed in `failures`); when none succeed it throws and nothing changes.
 */
export async function moreLikeVariant(opts: RegenerateOptions): Promise<RegenerateResult> {
  const base = findVariant(opts);
  const others = opts.variants.filter((v) => v.id !== base.id);
  if (others.length === 0) throw new VariantError("There are no other options to replace");
  const root = path.resolve(opts.root);
  const seed = await variantPatch(root, base);
  const L = base.letter.toUpperCase();
  const { ok, failures } = await buildVariants({
    root,
    slug: `${setSlug(base, /-(retry|like-[a-z]+)(-\d+)?$/)}-like-${base.letter}`,
    slots: others.map((v, k) => ({
      index: indexOfLetter(v.letter),
      direction: { name: `Like ${L}${others.length > 1 ? ` #${k + 1}` : ""}`, changes: [] },
    })),
    variantCount: opts.variants.length,
    head: base.baseCommit,
    baseRef: base.baseRef,
    task: {
      ...opts.task,
      basedOn: {
        letter: base.letter,
        ...(base.direction?.name ? { name: base.direction.name } : {}),
        ...(base.summary ? { summary: base.summary } : {}),
      },
    },
    agent: opts.agent,
    seed,
    ...(opts.startDevServer ? { startDevServer: opts.startDevServer } : {}),
    ...(opts.measureBundle ? { measureBundle: opts.measureBundle } : {}),
    ...(opts.measureLcp ? { measureLcp: opts.measureLcp } : {}),
    ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (ok.length === 0 || opts.signal?.aborted) {
    await cleanupVariants({ root, variants: ok });
    throw new VariantError(opts.signal?.aborted ? "More like this aborted" : `More like ${L} failed:\n${failures.join("\n")}`);
  }
  const byLetter = new Map(ok.map((v) => [v.letter, v]));
  const replaced: Record<string, string> = {};
  const gone: Variant[] = [];
  const next = opts.variants.map((v) => {
    const fresh = v.id === base.id ? undefined : byLetter.get(v.letter);
    if (!fresh) return v;
    replaced[v.id] = fresh.id;
    gone.push(v);
    return fresh;
  });
  await cleanupVariants({ root, variants: gone });
  return { variants: next, replaced, failures };
}

export interface CombineOptions extends Omit<RegenerateOptions, "id"> {
  /** What to keep from each option (2+ options with ticked hunks). */
  picks: CombinePick[];
  /** The designer's note for the combined option. */
  note?: string;
}

export interface CombineResult {
  /** The set with the combined option appended. */
  variants: Variant[];
  /** Id of the new option. */
  combined: string;
}

/**
 * **Combine** (#472): build one new option from the ticked hunks of two or more options. The agent
 * gets an instruction listing only those hunks, labelled by option (see {@link combineInstruction}),
 * and runs from the options' base commit on a new branch/worktree/dev server
 * (`inspa/<slug>-combined-<letter>`, the next free letter) through the same pipeline as Retry.
 * The new tile's direction is "Combined from B + C". The other options are never touched.
 * Overlapping picks are allowed (the sheet flags them; the agent is told to merge them). Throws (nothing
 * changes) on too few picks, unknown changes, or when the run fails.
 */
export async function combineVariants(opts: CombineOptions): Promise<CombineResult> {
  if (!opts.task.prompt?.trim()) throw new VariantError("task.prompt is required");
  const { prompt, label, letters, changes } = combineInstruction({
    prompt: opts.task.prompt,
    options: opts.variants,
    picks: opts.picks,
    ...(opts.note ? { note: opts.note } : {}),
  });
  const sources = opts.variants.filter((v) => opts.picks.some((p) => p.id === v.id));
  const first = sources[0]!;
  if (sources.some((v) => v.baseCommit !== first.baseCommit)) throw new VariantError("These options don't start from the same code");
  const root = path.resolve(opts.root);
  const next = Math.max(...opts.variants.map((v) => indexOfLetter(v.letter))) + 1;
  if (next > 25) throw new VariantError("The board is full (26 options)");
  const { ok, failures } = await buildVariants({
    root,
    slug: `${setSlug(first, /-(retry|like-[a-z]+|combined)(-\d+)?$/)}-combined`,
    slots: [{ index: next, direction: { name: label, changes } }],
    variantCount: opts.variants.length + 1,
    head: first.baseCommit,
    baseRef: first.baseRef,
    task: { ...opts.task, prompt },
    commitPrompt: opts.task.prompt,
    combinedFrom: letters,
    agent: opts.agent,
    ...(opts.startDevServer ? { startDevServer: opts.startDevServer } : {}),
    ...(opts.measureBundle ? { measureBundle: opts.measureBundle } : {}),
    ...(opts.measureLcp ? { measureLcp: opts.measureLcp } : {}),
    ...(opts.onEvent ? { onEvent: opts.onEvent } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const fresh = ok[0];
  if (!fresh || opts.signal?.aborted) {
    if (fresh) await cleanupVariants({ root, variants: [fresh] });
    throw new VariantError(opts.signal?.aborted ? "Combine aborted" : `${label} failed: ${failures.join("; ")}`);
  }
  return { variants: [...opts.variants, fresh], combined: fresh.id };
}
