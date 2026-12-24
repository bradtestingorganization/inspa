/**
 * `inspa doctor`: a ✓/!/✗ checklist of this machine and the project in this folder (#1444), each line with
 * what it means and the exact fix. `--json` prints the same as {@link DoctorReport}.
 *
 * Read only and quick by default ({@link DOCTOR_BUDGET_MS}): files are read, the expected dev port is asked
 * who holds it, git, gh and the Cursor CLI answer local questions, all bounded by one deadline
 * (./doctor-exec.ts). Nothing is installed, started or written.
 * `--deep` also starts the screenshot browser (downloading it once if none is found) and the dev server,
 * and stops them again (#1447).
 *
 * Exit code: 1 when a line is a problem (✗), else 0; `--fail-on warn` also fails on warnings (!),
 * `--fail-on never` never fails (the convention of `inspa check`).
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import {
  checkAgent,
  checkAgents,
  checkGh,
  checkNode,
  checkScreenshotBrowser,
  checkSignIn,
  coreModuleDir,
  CURSOR_SIGN_IN_FIX,
  cursorBins,
  selectedAgent,
  formatTimingTable,
  nodeDoctorDeps,
  RECENT_TIMINGS,
  recentEditTimings,
  sharedScreenshotBrowser,
  type BrowserStatus,
  type CheckResult,
  type DoctorDeps,
} from "@inspa/core";
import type { CliIO } from "./index.js";
import { checkDevServer, type DevServerCheckOptions, type DoctorLine } from "./doctor-devserver.js";
import { boundedRunner, DOCTOR_COMMAND_BUDGET_MS, plainRunner, type BoundedRunner } from "./doctor-exec.js";
import { githubAuthPath, readGithubAuth } from "./launcher/github-auth.js";
import { nodeWorkspaceFs } from "./workspace/index.js";
import { commandFor, INSTALL_HINT, nodeWhereDeps, whereInspa, type WhereDeps } from "./where.js";
import { doctorRedactor, nodeProjectDoctorDeps, runProjectChecks, type ProjectDoctorDeps, type ProjectSummary } from "./doctor-project.js";

/** `inspa doctor` without --deep finishes within this, on the 8 GB Mac that runs CI (doctor.test.ts measures it). */
export const DOCTOR_BUDGET_MS = 3000;

export type FailOn = "error" | "warn" | "never";

export interface DoctorOptions {
  cwd?: string;
  deps?: DoctorDeps;
  /** Use ANSI colours. Only true when stdout is a TTY. */
  color?: boolean;
  /**
   * Find (or download, once) the screenshot browser, with --deep. Default: the shared Playwright
   * resolver (Edge → Chrome → Playwright's Chromium → download). Tests inject a stub.
   */
  findBrowser?: (onProgress: (line: string) => void) => Promise<BrowserStatus>;
  /** This CLI's package root. Kept for callers; the plugin's install command is now `inspa init`'s. */
  cliRoot?: string;
  /**
   * The dev server check of --deep (#1447, ./doctor-devserver.ts): attach to the project's running dev
   * server or start it and stop it again. `false` leaves it out; an object replaces what it reaches
   * outside for (tests inject detection and the start).
   */
  devServer?: false | DevServerCheckOptions;
  /** The project checks (./doctor-project.ts): replacements for what they reach outside for, or `false` to leave them out. */
  project?: false | Partial<ProjectDoctorDeps>;
  /** `--app`: in a monorepo, the app to check. */
  app?: string;
  /** `--deep`: also start the screenshot browser and the dev server. */
  deep?: boolean;
  /** `--json`: print {@link DoctorReport} instead of the checklist. */
  json?: boolean;
  /** `--fail-on`: the lowest status that makes the exit code 1 (default `error`). */
  failOn?: FailOn;
  /**
   * Whether the inspa command is on PATH (ON-7b, ./where.ts): replacements for what it reaches outside
   * for, or `false` to leave the line out. Default: this machine's PATH, or `deps.env`'s when deps are injected.
   */
  command?: false | Partial<WhereDeps>;
  /** The clock (tests). */
  now?: () => number;
  /** Runs doctor's commands (default: bounded, ./doctor-exec.ts; with `deps`, their `exec` as given). */
  runner?: BoundedRunner;
}

/** `inspa doctor --json` (schemaVersion 1). New checks and fields may be added; none is removed or renamed without a new schemaVersion. */
export interface DoctorReport {
  schemaVersion: 1;
  /** The worst status of any check. */
  status: CheckStatus;
  /** True when --deep started the dev server and the screenshot browser. */
  deep: boolean;
  durationMs: number;
  /** What the project checks found, or null when no app was checked (a monorepo without --app, or `project: false`). */
  project: ProjectSummary | null;
  checks: { id: string; status: CheckStatus; message: string; why?: string; fix?: string; evidence?: string[] }[];
}

export type CheckStatus = "ok" | "warning" | "problem";

export function checkStatus(r: Pick<CheckResult, "ok" | "severity">): CheckStatus {
  return r.ok ? "ok" : r.severity === "warning" ? "warning" : "problem";
}

function cliVersion(): string {
  try {
    return (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    return "0.0.0";
  }
}

async function defaultFindBrowser(onProgress: (line: string) => void): Promise<BrowserStatus> {
  const browser = sharedScreenshotBrowser();
  const off = browser.onStatus((s) => {
    if (s.state === "downloading") onProgress(s.message);
  });
  try {
    return await browser.prepare();
  } finally {
    off();
  }
}

const ANSI = { green: "\x1b[32m", red: "\x1b[31m", yellow: "\x1b[33m", dim: "\x1b[2m", reset: "\x1b[0m" } as const;

export function formatResults(results: readonly (CheckResult | DoctorLine)[], color = false): string {
  const paint = (c: keyof typeof ANSI, s: string) => (color ? `${ANSI[c]}${s}${ANSI.reset}` : s);
  const lines = ["Inspa doctor", ""];
  for (const r of results) {
    const mark = r.ok ? paint("green", "✓") : r.severity === "warning" ? paint("yellow", "!") : paint("red", "✗");
    lines.push(`${mark} ${r.message}`);
    const more = r as DoctorLine;
    if (!r.ok && more.why) lines.push(`    ${paint("dim", "why:")} ${more.why}`);
    if (!r.ok && r.fix) lines.push(`    ${paint("dim", "fix:")} ${r.fix}`);
    if (!r.ok && more.evidence?.length) {
      lines.push(`    ${paint("dim", more.evidenceIsTail ? "the last lines it printed:" : "from its output:")}`);
      for (const line of more.evidence) lines.push(`      ${paint("dim", line)}`);
    }
    if (!r.ok && more.lastError?.length) {
      lines.push(`    ${paint("dim", "the last error it printed:")}`);
      for (const line of more.lastError) lines.push(`      ${paint("dim", line)}`);
    }
  }
  const errors = results.filter((r) => !r.ok && r.severity !== "warning").length;
  const warnings = results.filter((r) => !r.ok && r.severity === "warning").length;
  lines.push("");
  if (errors === 0 && warnings === 0) lines.push(paint("green", "All checks passed. You're ready to use Inspa."));
  else if (errors === 0) lines.push(paint("yellow", `Ready, with ${warnings} warning${warnings === 1 ? "" : "s"}.`));
  else lines.push(paint("red", `${errors} problem${errors === 1 ? "" : "s"} to fix before using Inspa.`));
  return `${lines.join("\n")}\n`;
}

/**
 * `inspa doctor --timings` (#1372): the last 20 timed edits of the project in `cwd`, newest
 * first, as a table: total, the four parts (start, reading, writing, reload) and Inspa's own
 * overhead. Read from the saved design sessions, so it works while Inspa is not running.
 */
export async function doctorTimings(io: CliIO, cwd: string = process.cwd()): Promise<number> {
  const rows = await recentEditTimings(cwd, RECENT_TIMINGS);
  io.out(`Inspa edit timings (last ${RECENT_TIMINGS})\n\n${formatTimingTable(rows)}`);
  return 0;
}

/** `gh`, or else Inspa's own sign-in, which does the same. */
function checkGithub(dir: string, deps: DoctorDeps): CheckResult {
  const gh = checkGh(dir, deps);
  const own = gh.ok ? null : readGithubAuth(githubAuthPath(deps.env));
  return own ? { id: "gh", ok: true, message: `Signed in to GitHub in Inspa as ${own.login}` } : gh;
}

/** A line whose command did not answer in time says so, as a warning, instead of guessing from no answer. */
function lateCommands(lines: CheckResult[], runner: BoundedRunner, env: Record<string, string | undefined>): DoctorLine[] {
  const late = new Set(runner.timedOut());
  const cursor = cursorBins(env).find((bin) => late.has(basename(bin)));
  const said = (what: string, cmd: string) =>
    `${what} did not answer in ${runner.seconds} s, so doctor could not check it. Run \`${cmd}\` yourself to see what it waits for.`;
  return lines.map((l): DoctorLine => {
    if (l.id === "gh" && late.has("gh"))
      return {
        id: "gh",
        ok: false,
        severity: "warning",
        message: said("GitHub CLI (gh)", "gh auth status"),
        fix: "If gh keeps hanging, reinstall it from https://cli.github.com.",
      };
    if (!cursor) return l;
    const msg = said(`The Cursor CLI (\`${cursor}\`)`, `${cursor} status`);
    if (l.id === "agents") {
      const message = l.message.replace(/Cursor CLI not (signed in|found)/, "Cursor CLI did not answer");
      return { ...l, ok: false, severity: "warning", message: `${message} ${msg}`, fix: CURSOR_SIGN_IN_FIX };
    }
    if ((l.id === "agent" || l.id === "signin") && selectedAgent(env) === "cursor")
      return { id: l.id, ok: false, severity: "warning", message: msg, fix: CURSOR_SIGN_IN_FIX };
    return l;
  });
}

/**
 * The `command` line (ON-7b, #1671): is `inspa` on PATH, and if not, how to install it and the line that
 * runs it meanwhile. Not on PATH is a warning: everything works, but lines inspa prints fall back to the long form.
 */
export function checkInspaCommand(deps: WhereDeps): DoctorLine {
  const reach = whereInspa(deps);
  if (reach.how === "shim") return { id: "command", ok: true, message: `The inspa command is on PATH (${reach.path}).` };
  const now = commandFor(reach);
  const message = reach.how === "npx" ? "The inspa command isn't on PATH; it runs through npx in this project only." : "The inspa command isn't on PATH.";
  return { id: "command", ok: false, severity: "warning", message, fix: `${INSTALL_HINT} Until then, run it as \`${now}\`.` };
}

/** The exit code for these results under `--fail-on`. */
export function doctorExitCode(results: readonly Pick<CheckResult, "ok" | "severity">[], failOn: FailOn = "error"): number {
  if (failOn === "never") return 0;
  const statuses = results.map(checkStatus);
  if (statuses.includes("problem")) return 1;
  return failOn === "warn" && statuses.includes("warning") ? 1 : 0;
}

export async function doctor(io: CliIO, options: DoctorOptions = {}): Promise<number> {
  const now = options.now ?? Date.now;
  const started = now();
  const cwd = options.cwd ?? process.cwd();
  const base = options.deps ?? nodeDoctorDeps();
  const deep = options.deep ?? false;
  // In --json mode stdout is the report alone: progress lines go to stderr.
  const progress = options.json ? io.err : io.out;
  const moduleDirs = [coreModuleDir()];
  // Every command doctor runs is bounded and shares one deadline (./doctor-exec.ts); injected deps run as given.
  const runner = options.runner ?? (options.deps ? plainRunner(options.deps.exec) : boundedRunner({ env: base.env, start: started }));
  const deps: DoctorDeps = { ...base, exec: runner.sync };

  try {
    return await checkAndReport(io, options, { cwd, deps, runner, started, now, deep, progress, moduleDirs });
  } finally {
    // No command doctor started outlives it, whatever happened above (an error, --json, a hang).
    await runner.reap();
  }
}

interface RunState {
  cwd: string;
  deps: DoctorDeps;
  runner: BoundedRunner;
  started: number;
  now: () => number;
  deep: boolean;
  progress: (text: string) => void;
  moduleDirs: string[];
}

async function checkAndReport(io: CliIO, options: DoctorOptions, { cwd, deps, runner, started, now, deep, progress, moduleDirs }: RunState): Promise<number> {
  // gh and the Cursor CLI are asked at once, while the project is read.
  const asked = runner.prefetch([
    ["gh", ["--version"], cwd],
    ["gh", ["auth", "token"], cwd, { discardStdout: true }],
    ...cursorBins(deps.env).flatMap((bin) => [[bin, ["--version"], cwd] as const, [bin, ["status"], cwd] as const]),
  ]);
  const lines: DoctorLine[] = [checkNode(deps)];
  let project: ProjectSummary | null = null;
  if (options.project !== false) {
    const projectDeps: ProjectDoctorDeps = { ...nodeProjectDoctorDeps(runner, deps.env, cliVersion(), started + DOCTOR_COMMAND_BUDGET_MS), ...options.project };
    const checked = await runProjectChecks(cwd, projectDeps, options.app === undefined ? {} : { app: options.app });
    lines.push(...checked.lines);
    project = checked.project;
  }
  await asked;
  const dir = project?.dir ?? cwd;
  lines.push(
    ...lateCommands([checkGithub(dir, deps), checkAgent(dir, deps, moduleDirs), checkSignIn(deps, dir), checkAgents(dir, deps, moduleDirs)], runner, deps.env),
  );
  if (options.command !== false) lines.push(checkInspaCommand({ ...nodeWhereDeps(dir, deps.env), ...options.command }));
  if (deep) {
    const browser = await (options.findBrowser ?? defaultFindBrowser)((line) => progress(`${line}\n`));
    lines.push(checkScreenshotBrowser(browser));
    if (options.devServer !== false) lines.push(await checkDevServer(dir, progress, options.devServer));
  }
  // Every line, the machine's too (an agent's binary path, a key in the environment), is redacted the same way.
  const redact = doctorRedactor(dir, (options.project && options.project.fs) || nodeWorkspaceFs, deps.env);
  const clean = (l: DoctorLine): DoctorLine => ({
    ...l,
    message: redact(l.message),
    ...(l.fix ? { fix: redact(l.fix) } : {}),
    ...(l.why ? { why: redact(l.why) } : {}),
    ...(l.evidence ? { evidence: l.evidence.map(redact) } : {}),
    ...(l.lastError ? { lastError: l.lastError.map(redact) } : {}),
  });
  lines.splice(0, lines.length, ...lines.map(clean));
  if (project?.devCommand) project = { ...project, devCommand: redact(project.devCommand) };
  const durationMs = Math.max(0, Math.round(now() - started));

  if (options.json) {
    const statuses = lines.map(checkStatus);
    const report: DoctorReport = {
      schemaVersion: 1,
      status: statuses.includes("problem") ? "problem" : statuses.includes("warning") ? "warning" : "ok",
      deep,
      durationMs,
      project,
      checks: lines.map((l) => ({
        id: l.id,
        status: checkStatus(l),
        message: l.message,
        ...(!l.ok && l.why ? { why: l.why } : {}),
        ...(!l.ok && l.fix ? { fix: l.fix } : {}),
        ...(!l.ok && l.evidence?.length ? { evidence: [...l.evidence, ...(l.lastError ?? [])] } : {}),
      })),
    };
    io.out(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    io.out(formatResults(lines, options.color ?? false));
    const seconds = (durationMs / 1000).toFixed(1);
    io.out(
      deep
        ? `Checked in ${seconds} s.\n`
        : `Checked in ${seconds} s, reading files only. \`inspa doctor --deep\` also starts your dev server and the screenshot browser once.\n`,
    );
  }
  return doctorExitCode(lines, options.failOn);
}
