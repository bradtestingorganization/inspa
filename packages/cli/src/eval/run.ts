/**
 * `inspa eval` (#1504, QH-2): score an agent's edits through inspa on a fixed task set.
 *
 *   inspa eval [--agent fake|claude|openai|cursor] [--model <id>] [--tasks <file>] [--only <id,...>]
 *              [--fake-mode wrong-element|off-token|bad] [--out <dir>] [--baseline <file>] [--update-baseline]
 *
 * Each task runs once, on a fresh temp copy of its app made a git repo: one `runEdit` from `@inspa/core` with the
 * check pass on, aimed at the task's element. `./score.ts` turns the terminal event into the task's record. The run
 * writes `report.json` and `report.md` to `--out`, prints the table, and compares with the baseline.
 *
 * Never in PR CI: a real agent is refused when `CI` is set. Tests use the fake agent only.
 */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type DomRenderer, renderRoutes } from "./dom.js";
import { compare, parseElement, renderTable, summarize, taskRecord, type EvalEvent, type EvalReport, type EvalTask, type TaskRecord } from "./score.js";

export const EVAL_AGENTS = ["fake", "claude", "openai", "cursor"] as const;
export const FAKE_MODES = ["wrong-element", "off-token", "bad"] as const;
export type FakeMode = (typeof FAKE_MODES)[number];

/** The committed task set and baseline, beside the package (`packages/cli/eval/`): not published, run from the repo. */
export const EVAL_DIR = fileURLToPath(new URL("../../eval/", import.meta.url));
export const DEFAULT_TASKS = join(EVAL_DIR, "tasks.json");
export const DEFAULT_BASELINE = join(EVAL_DIR, "baseline.json");
/** The platform's canonical task set (#1528) and its committed baseline: the fake agent on the tasks that run without
 * fetched real-world apps (Ledgerly's), so a regression on that set shows as a diff too. */
export const PLATFORM_TASKS = resolve(EVAL_DIR, "../../../scripts/eval/tasks.json");
export const PLATFORM_BASELINE = join(EVAL_DIR, "baseline-platform.json");

/** The committed baseline a task set compares with by default, or `null` for a task set that has none. */
export function baselineFor(tasks: string): string | null {
  const file = resolve(tasks);
  if (file === resolve(DEFAULT_TASKS)) return DEFAULT_BASELINE;
  if (file === PLATFORM_TASKS) return PLATFORM_BASELINE;
  return null;
}

export const EVAL_HELP = `Usage: inspa eval [--agent fake|claude|openai|cursor] [--model <id>] [--tasks <file>]
                  [--only <id,...>] [--fake-mode wrong-element|off-token|bad]
                  [--out <dir>] [--runs <dir>] [--baseline <file> | --no-baseline] [--update-baseline]
                  [--no-dom]

Runs a fixed task set (the 50 gate 11 prompts on the Ledgerly demo) through inspa with an agent,
one edit per task on a fresh copy of the app, with the check pass on. Each task records whether
it landed, landed on the element it was aimed at, the check pass's verdict, the on-system score,
contrast findings, files touched outside the element's file, time and tokens.

Writes report.json and report.md to --out (default: .inspa/eval), prints the table, and
compares with the committed baseline (packages/cli/eval/baseline.json): what got better or
worse. Exit code 1 when a task that passed in the baseline fails now. The platform's set
(--tasks scripts/eval/tasks.json) compares with packages/cli/eval/baseline-platform.json;
another task set has no committed baseline: pass --baseline <file>.

  --agent <name>        The adapter (default: fake). A real agent costs money and a key;
                        it is refused when CI is set.
  --model <id>          The model to ask the adapter for (default: its own).
  --tasks <file>        Another task set (default: packages/cli/eval/tasks.json), or the
                        platform's set, scripts/eval/tasks.json (#1528): its tasks run under
                        their own ids, nothing-selected tasks as open runs, and its real-world
                        apps from INSPA_EVAL_APPS/<name> (skipped, and said so, when unset).
  --only <id,...>       Only these tasks.
  --fake-mode <mode>    Make the fake agent bad on purpose: wrong-element (edits elsewhere
                        in the file), off-token (ignores the check's findings), bad (both).
  --out <dir>           Where to write the report.
  --runs <dir>          Where each task's run directory goes (default: <out>/runs):
                        <runs>/<task id>/result.json, before/<path>, after/<path>,
                        dom/<route>.html for a task with dom checks: the input of
                        node scripts/eval/check.mjs <runs> (#1528).
  --no-dom              Don't render dom/<route>.html (each needs the app's Vite and
                        Playwright's Chromium: npx playwright install chromium).
  --baseline <file>     Compare with this report instead of the committed one.
  --no-baseline         Don't compare.
  --update-baseline     Write this run's report.json as the baseline (the task set's
                        committed one, or --baseline <file>).

inspa eval compare <runA> <runB> compares two runs task by task (inspa eval compare --help).
`;

export class EvalUsageError extends Error {}

export interface EvalOptions {
  agent: string;
  model?: string;
  tasks: string;
  only?: string[];
  fakeMode?: FakeMode;
  out: string;
  baseline: string | null;
  /** One run directory per task goes here (`<runs>/<task id>/result.json`, `before/`, `after/`): check.mjs's input. */
  runs: string;
  updateBaseline: boolean;
  /** Render the routes a task's `dom` checks name after its run (default on; `--no-dom` skips it). */
  dom: boolean;
  help: boolean;
}

export function parseEvalArgs(argv: readonly string[], cwd: string): EvalOptions {
  const opts: EvalOptions = {
    agent: "fake",
    tasks: DEFAULT_TASKS,
    out: resolve(cwd, ".inspa", "eval"),
    runs: "",
    baseline: DEFAULT_BASELINE,
    updateBaseline: false,
    dom: true,
    help: false,
  };
  // `undefined`: not given, so the task set's committed baseline (`baselineFor`), worked out once --tasks is known.
  let baseline: string | null | undefined;
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const eq = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const name = eq > 0 ? raw.slice(0, eq) : raw;
    const value = (): string => {
      if (eq > 0) return raw.slice(eq + 1);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-")) throw new EvalUsageError(`${name} needs a value`);
      i++;
      return next;
    };
    switch (name) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--agent": {
        const a = value().trim().toLowerCase();
        if (!(EVAL_AGENTS as readonly string[]).includes(a)) throw new EvalUsageError(`--agent must be one of ${EVAL_AGENTS.join(", ")} (got ${a})`);
        opts.agent = a;
        break;
      }
      case "--model":
        opts.model = value();
        break;
      case "--tasks":
        opts.tasks = resolve(cwd, value());
        break;
      case "--only":
        opts.only = value()
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        break;
      case "--fake-mode": {
        const m = value();
        if (!(FAKE_MODES as readonly string[]).includes(m)) throw new EvalUsageError(`--fake-mode must be one of ${FAKE_MODES.join(", ")} (got ${m})`);
        opts.fakeMode = m as FakeMode;
        break;
      }
      case "--out":
        opts.out = resolve(cwd, value());
        break;
      case "--runs":
        opts.runs = resolve(cwd, value());
        break;
      case "--baseline":
        baseline = resolve(cwd, value());
        break;
      case "--no-baseline":
        baseline = null;
        break;
      case "--update-baseline":
        opts.updateBaseline = true;
        break;
      case "--no-dom":
        opts.dom = false;
        break;
      default:
        throw new EvalUsageError(`unknown argument ${raw}`);
    }
  }
  if (!opts.runs) opts.runs = join(opts.out, "runs");
  if (opts.updateBaseline && baseline === null) throw new EvalUsageError("--update-baseline needs a baseline to write; drop --no-baseline");
  opts.baseline = baseline === undefined ? baselineFor(opts.tasks) : baseline;
  // Never write one task set's run over another set's committed baseline.
  if (opts.updateBaseline && !opts.baseline)
    throw new EvalUsageError(`--update-baseline: ${opts.tasks} has no committed baseline; pass --baseline <file> to write one`);
  if (opts.fakeMode && opts.agent !== "fake") throw new EvalUsageError("--fake-mode only works with --agent fake");
  return opts;
}

/** A real agent costs a key and money, and never runs in CI (CLAUDE.md, #613). */
export function checkAgentAllowed(agent: string, env: NodeJS.ProcessEnv = process.env): void {
  if (agent === "fake") return;
  const ci = env["CI"];
  if (ci && ci !== "0" && ci.toLowerCase() !== "false")
    throw new EvalUsageError(`inspa eval never runs a real agent in CI (CI=${ci}); run it on your own machine, or use --agent fake`);
}

interface PromptSet {
  app: string;
  prompts: Array<{ id: string; kind: string; prompt: string; agent?: string; target: { file: string; element: string } }>;
}

export interface TaskSet {
  /** The app folder each set's tasks run on, by set name. */
  apps: Map<string, string>;
  tasks: EvalTask[];
  /** Apps left out, with why (a real-world app not fetched into `INSPA_EVAL_APPS`), and how many tasks went with them. */
  skipped: Array<{ app: string; tasks: number; why: string }>;
}

const ELEMENT_RE = /^[\w./-]+\.(tsx|jsx|ts|js):\d+:\d+$/;

/**
 * The task set: `{ schemaVersion: 1, sets: [{ name, prompts, app }] }`, each `prompts` a gate 11 prompts file
 * (`scripts/gate11/prompts.json`'s shape) and `app` the folder its tasks run on, both relative to the task file.
 * A prompt's `agent` (`fake:stubborn`) is the fake agent's behaviour for gate 11; the eval sends every agent the
 * same prompt and leaves bad behaviour to `--fake-mode`.
 */
export function loadTaskSet(file: string, env: NodeJS.ProcessEnv = process.env): TaskSet {
  let cfg: { schemaVersion?: unknown; sets?: Array<{ name?: unknown; prompts?: unknown; app?: unknown }>; tasks?: unknown; apps?: unknown };
  try {
    cfg = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new EvalUsageError(`can't read the task set ${file}: ${(e as Error).message}`);
  }
  if (cfg.schemaVersion === 1 && Array.isArray(cfg.tasks)) return loadPlatformTaskSet(file, cfg as PlatformTaskFile, env);
  if (cfg.schemaVersion !== 1 || !Array.isArray(cfg.sets) || !cfg.sets.length)
    throw new EvalUsageError(`${file}: needs schemaVersion 1 and a non-empty "sets" list`);
  const apps = new Map<string, string>();
  const tasks: EvalTask[] = [];
  const seen = new Set<string>();
  for (const s of cfg.sets) {
    if (typeof s.name !== "string" || typeof s.prompts !== "string" || typeof s.app !== "string")
      throw new EvalUsageError(`${file}: each set needs "name", "prompts" and "app"`);
    const app = resolve(dirname(file), s.app);
    if (!existsSync(app)) throw new EvalUsageError(`${file}: set ${s.name}: no app at ${app}`);
    apps.set(s.name, app);
    let set: PromptSet;
    try {
      set = JSON.parse(readFileSync(resolve(dirname(file), s.prompts), "utf8"));
    } catch (e) {
      throw new EvalUsageError(`${file}: set ${s.name}: can't read ${s.prompts}: ${(e as Error).message}`);
    }
    for (const p of set.prompts ?? []) {
      if (typeof p.id !== "string" || typeof p.prompt !== "string" || !p.target || !ELEMENT_RE.test(p.target.element ?? ""))
        throw new EvalUsageError(`${file}: set ${s.name}: a prompt needs id, prompt and target.element (file:line:column): ${JSON.stringify(p).slice(0, 120)}`);
      const id = seen.has(p.id) ? `${s.name}/${p.id}` : p.id;
      seen.add(id);
      tasks.push({ id, set: s.name, kind: p.kind ?? "other", prompt: p.prompt, target: { file: p.target.file, element: p.target.element } });
    }
  }
  if (!tasks.length) throw new EvalUsageError(`${file}: no tasks`);
  return { apps, tasks, skipped: [] };
}

/** `scripts/eval/tasks.json` (#1528): apps by name, and tasks with a target (or `null`) and what to expect. */
interface PlatformTaskFile {
  apps?: Record<string, { dir?: unknown; realWorld?: unknown; repo?: unknown; sha?: unknown }>;
  tasks: Array<{
    id?: unknown;
    app?: unknown;
    category?: unknown;
    prompt?: unknown;
    target?: { element?: unknown } | null;
    expect?: { landed?: unknown; allow?: unknown; forbid?: unknown; checks?: unknown };
  }>;
}

/** The folder above `from` (or `from` itself) that holds `dir`: the repo root for `examples/ledgerly`. */
function findUp(from: string, dir: string): string | null {
  if (isAbsolute(dir)) return existsSync(dir) ? dir : null;
  for (let at = resolve(from); ; at = dirname(at)) {
    if (existsSync(join(at, dir))) return join(at, dir);
    if (dirname(at) === at) return null;
  }
}

const strings = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : undefined);

/**
 * The platform's canonical task set (`scripts/eval/tasks.json`, #1528). A repo app (`dir`) is found from the task
 * file up; a real-world app (`realWorld`, pinned by repo and sha) is read from `INSPA_EVAL_APPS/<realWorld>`, the folder
 * `scripts/eval/check.mjs` reads it from too, and its tasks are skipped (and said so) when it is not there. Task ids
 * stay as they are, so each run directory is named after the id check.mjs scores.
 */
function loadPlatformTaskSet(file: string, cfg: PlatformTaskFile, env: NodeJS.ProcessEnv): TaskSet {
  const apps = new Map<string, string>();
  const missing = new Map<string, string>();
  for (const [name, app] of Object.entries(cfg.apps ?? {})) {
    if (app.realWorld !== undefined) {
      const root = env["INSPA_EVAL_APPS"];
      // By its `realWorld` name, as check.mjs's appDirFor reads it.
      const folder = typeof app.realWorld === "string" ? app.realWorld : name;
      const at = root ? resolve(root, folder) : null;
      if (at && existsSync(at)) apps.set(name, at);
      else
        missing.set(
          name,
          root
            ? `not fetched: no ${at} (check out ${String(app.repo)} at ${String(app.sha)}, folder ${String(app.dir)})`
            : `a real-world app: set INSPA_EVAL_APPS to a folder holding it as ${folder}/ (${String(app.repo)} at ${String(app.sha)}, folder ${String(app.dir)})`,
        );
      continue;
    }
    if (typeof app.dir !== "string") throw new EvalUsageError(`${file}: app ${name} needs "dir" or "realWorld"`);
    const at = findUp(dirname(file), app.dir);
    if (!at) throw new EvalUsageError(`${file}: app ${name}: no ${app.dir} above ${dirname(file)}`);
    apps.set(name, at);
  }
  const tasks: EvalTask[] = [];
  const skipped = new Map<string, number>();
  const seen = new Set<string>();
  for (const t of cfg.tasks) {
    const element = t.target?.element;
    if (typeof t.id !== "string" || typeof t.prompt !== "string" || typeof t.app !== "string" || (t.target != null && !ELEMENT_RE.test(String(element))))
      throw new EvalUsageError(
        `${file}: a task needs id, app, prompt and target.element (file:line:column) or target null: ${JSON.stringify(t).slice(0, 120)}`,
      );
    if (seen.has(t.id)) throw new EvalUsageError(`${file}: task ${t.id} twice`);
    seen.add(t.id);
    if (missing.has(t.app)) {
      skipped.set(t.app, (skipped.get(t.app) ?? 0) + 1);
      continue;
    }
    if (!apps.has(t.app)) throw new EvalUsageError(`${file}: task ${t.id}: no app ${t.app} in "apps"`);
    const target = t.target == null ? null : { file: parseElement(String(element)).file, element: String(element) };
    const allow = strings(t.expect?.allow);
    const forbid = strings(t.expect?.forbid);
    const checks = Array.isArray(t.expect?.checks) ? (t.expect.checks as Array<{ type?: unknown; route?: unknown } | null>) : [];
    const domRoutes = [...new Set(checks.flatMap((c) => (c?.type === "dom" && typeof c.route === "string" && c.route.startsWith("/") ? [c.route] : [])))];
    tasks.push({
      id: t.id,
      set: t.app,
      kind: typeof t.category === "string" ? t.category : "other",
      prompt: t.prompt,
      target,
      ...(t.expect?.landed === false ? { expectLanded: false } : {}),
      ...(allow ? { allow } : {}),
      ...(forbid ? { forbid } : {}),
      ...(domRoutes.length ? { domRoutes } : {}),
    });
  }
  if (!tasks.length) throw new EvalUsageError(`${file}: no task can run (${[...missing.values()].join("; ")})`);
  return { apps, tasks, skipped: [...skipped].map(([app, n]) => ({ app, tasks: n, why: missing.get(app)! })) };
}

/** The prompt the agent is sent: the task's, plus the fake agent's bad-behaviour hints on its first line. */
export function promptFor(task: EvalTask, fakeMode: FakeMode | undefined): string {
  const hints = [
    ...(fakeMode === "wrong-element" || fakeMode === "bad" ? ["fake:elsewhere"] : []),
    ...(fakeMode === "off-token" || fakeMode === "bad" ? ["fake:stubborn"] : []),
  ];
  if (!hints.length) return task.prompt;
  const [first, ...rest] = task.prompt.split("\n");
  return [`${first} ${hints.join(" ")}`, ...rest].join("\n");
}

/** Left out of each copy of the app: installs, builds and caches. */
const SKIP = new Set(["node_modules", "dist", ".inspa", ".turbo", ".vite", ".git"]);

/** A fresh copy of the app in a temp folder, committed as a git repo (runEdit needs a work tree). */
export function freshCopy(appDir: string): string {
  const dir = mkdtempSync(join(tmpdir(), "inspa-eval-"));
  cpSync(appDir, dir, {
    recursive: true,
    filter: (src) =>
      !relative(appDir, src)
        .split(/[\\/]/)
        .some((part) => SKIP.has(part)),
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=inspa-eval", "-c", "user.email=eval@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "app");
  return dir;
}

/** Files the run changed in a work tree, app-relative, from git (whatever the agent says), minus inspa's own state. */
export function changedFiles(dir: string): string[] {
  const out = execFileSync("git", ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd: dir, encoding: "utf8" });
  const files: string[] = [];
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    files.push(entry.slice(3));
    // A rename's entry is followed by its old path: that file changed too (it is gone).
    if (status.includes("R") || status.includes("C")) files.push(parts[++i] ?? "");
  }
  return [...new Set(files.filter((f) => f && !/^\.?inspa\//.test(f)))].sort();
}

/** One task's run directory, as `scripts/eval/README.md` (#1528) lays it out: what `scripts/eval/check.mjs` scores. */
export interface RunDir {
  result: {
    task: string;
    agent: string;
    landed: boolean;
    files: string[];
    checkPass: "clean" | "retried" | "marked" | "skipped" | null;
    onSystem: number | null;
    tokens: number | null;
    ms: number;
    error: string | null;
  };
  /** Each changed file before the run (absent for a new file), and as the run left it (absent for a deleted one). */
  before: Record<string, string>;
  after: Record<string, string>;
  /** The rendered HTML of each route a `dom` check names, after the run (`dom/<route>.html`). */
  dom?: Record<string, string>;
}

/** The route's snapshot file name, as check.mjs's `domSnapshotName`: `index.html` for `/`, `billing__new.html` for `/billing/new`. */
export function domSnapshotName(route: string): string {
  const slug = route.replace(/^\/+|\/+$/g, "").replace(/[^A-Za-z0-9._-]+/g, "__");
  return `${slug || "index"}.html`;
}

/** Reads a changed file's two sides from the task's copy: HEAD is the pristine app, the work tree is what the run left. */
export function captureSides(dir: string, files: readonly string[]): Pick<RunDir, "before" | "after"> {
  const before: Record<string, string> = {};
  const after: Record<string, string> = {};
  for (const f of files) {
    try {
      before[f] = execFileSync("git", ["show", `HEAD:${f}`], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 << 20 });
    } catch {
      /* new file */
    }
    const abs = join(dir, f);
    if (existsSync(abs)) after[f] = readFileSync(abs, "utf8");
  }
  return { before, after };
}

/** The run directory's result.json fields from a task's record (`files` from git, not the record). */
export function runResult(rec: TaskRecord, agent: string, files: string[]): RunDir["result"] {
  const tokens = rec.tokens.input + rec.tokens.output;
  return {
    task: rec.id,
    agent,
    landed: rec.landed,
    files,
    // `skipped`: a step landed but the check pass never ran on it; `null`: no step reached it.
    checkPass: rec.check === "none" ? (rec.landed ? "skipped" : null) : rec.check,
    onSystem: rec.onSystem ? (rec.onSystem.share ?? null) : null,
    tokens: tokens > 0 ? tokens : null,
    ms: rec.durationMs,
    error: rec.error,
  };
}

/** Folder name for a task id (`set/id` ids from a second set stay one folder). */
export function runDirName(id: string): string {
  return id.replace(/[\\/]/g, "__");
}

/** Writes `<dir>/result.json`, `before/<path>`, `after/<path>` and `dom/<route>.html`: the layout of check.mjs's `writeRunDir`. */
export function writeRunDir(dir: string, run: RunDir): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [side, files] of [
    ["before", run.before],
    ["after", run.after],
  ] as const)
    for (const [f, text] of Object.entries(files)) {
      const abs = join(dir, side, f);
      if (relative(join(dir, side), abs).startsWith("..")) continue;
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, text);
    }
  for (const [route, html] of Object.entries(run.dom ?? {})) {
    mkdirSync(join(dir, "dom"), { recursive: true });
    writeFileSync(join(dir, "dom", domSnapshotName(route)), html);
  }
  writeFileSync(join(dir, "result.json"), `${JSON.stringify({ schemaVersion: 1, ...run.result }, null, 2)}\n`);
}

/** What the runner needs from `@inspa/core` (injected in tests). */
export interface EvalCore {
  runEdit(opts: { root: string; selection: { src: string }; prompt: string; agent: unknown; checkPass: boolean; timeoutMs: number; openRun?: unknown }): {
    result: Promise<unknown>;
  };
  getAgent(name: string, opts?: { model?: string }): unknown;
  /** Nothing selected (an open run, #1133): what the agent is told about the project, and the run's anchor. */
  openRunContext?(root: string): { openRun: unknown; anchor?: string };
}

/** One task: a fresh copy, one runEdit with the check pass on, the record, the copy removed. */
export async function runTask(
  core: EvalCore,
  appDir: string,
  task: EvalTask,
  opts: Pick<EvalOptions, "agent" | "model" | "fakeMode">,
  runsDir?: string,
  /** Renders the task's dom check routes after the run (`./dom.ts`); `log` says why a snapshot is missing. */
  dom?: { render: DomRenderer; log: (text: string) => void },
): Promise<TaskRecord> {
  const dir = freshCopy(appDir);
  const t0 = Date.now();
  let source: string | null = null;
  try {
    if (task.target) source = readFileSync(join(dir, task.target.file), "utf8");
  } catch {
    source = null;
  }
  let event: EvalEvent | null;
  let files: string[] = [];
  let sides: Pick<RunDir, "before" | "after"> = { before: {}, after: {} };
  let snapshots: Record<string, string> = {};
  try {
    // Nothing selected: an open run, anchored where the app's own prompt bar anchors it (`openRunContext`).
    const open = task.target ? null : core.openRunContext ? core.openRunContext(dir) : null;
    if (!task.target && !open?.anchor) throw new Error("nothing selected, and no open run context for this app");
    const job = core.runEdit({
      root: dir,
      selection: { src: task.target ? task.target.element : open!.anchor! },
      ...(open ? { openRun: open.openRun } : {}),
      prompt: promptFor(task, opts.fakeMode),
      agent: core.getAgent(opts.agent, opts.model ? { model: opts.model } : {}),
      checkPass: true,
      timeoutMs: 5 * 60_000,
    });
    event = (await job.result) as EvalEvent;
  } catch (e) {
    // The eval could not run the edit at all (no open run context, runEdit threw): a terminal event of its own.
    event = { type: "error", jobId: "", reason: "agent-failed", message: (e as Error)?.message ?? String(e), files: [], durationMs: 0 };
  }
  try {
    if (runsDir) {
      files = changedFiles(dir);
      sides = captureSides(dir, files);
      // After the changed files are read: rendering links the app's install into the copy.
      const routes = task.domRoutes ?? [];
      if (dom && routes.length)
        snapshots = await dom.render(dir, appDir, routes).catch((e: unknown) => {
          dom.log(`[eval] ${task.id}: no DOM snapshot of ${routes.join(", ")}: ${(e as Error)?.message ?? String(e)}\n`);
          return {};
        });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const rec0 = taskRecord(task, event, source);
  const rec = rec0.durationMs ? rec0 : { ...rec0, durationMs: Date.now() - t0 };
  if (runsDir) {
    const agent = opts.fakeMode ? `${opts.agent} (${opts.fakeMode})` : opts.agent;
    writeRunDir(join(runsDir, runDirName(task.id)), { result: runResult(rec, agent, files), ...sides, dom: snapshots });
  }
  return rec;
}

export interface EvalIO {
  out: (text: string) => void;
  err: (text: string) => void;
}

export async function runEval(
  argv: readonly string[],
  io: EvalIO,
  cwd: string,
  deps: { core?: EvalCore; env?: NodeJS.ProcessEnv; renderDom?: DomRenderer } = {},
): Promise<number> {
  // `inspa eval compare <runA> <runB>` (#1752, QH-2b): reads two runs' result.json files, runs nothing.
  if (argv[0] === "compare") return (await import("./compare.js")).runCompare(argv.slice(1), io, cwd);
  let opts: EvalOptions;
  let set: TaskSet;
  try {
    opts = parseEvalArgs(argv, cwd);
    if (opts.help) {
      io.out(EVAL_HELP);
      return 0;
    }
    checkAgentAllowed(opts.agent, deps.env ?? process.env);
    set = loadTaskSet(opts.tasks, deps.env ?? process.env);
    if (opts.only) {
      const unknown = opts.only.filter((id) => !set.tasks.some((t) => t.id === id));
      if (unknown.length) throw new EvalUsageError(`--only: no task ${unknown.join(", ")} in ${opts.tasks}`);
      set.tasks = set.tasks.filter((t) => opts.only!.includes(t.id));
    }
  } catch (e) {
    if (e instanceof EvalUsageError) {
      io.err(`${e.message}\n\n${EVAL_HELP}`);
      return 2;
    }
    throw e;
  }
  const core = deps.core ?? ((await import("@inspa/core")) as unknown as EvalCore);
  const agentLabel = opts.fakeMode ? `${opts.agent} (${opts.fakeMode})` : opts.agent;
  // DOM snapshots for dom checks: the real renderer (Vite plus Playwright's Chromium) unless --no-dom; tests inject one.
  const render = opts.dom ? (deps.renderDom ?? (deps.core ? undefined : renderRoutes)) : undefined;
  for (const s of set.skipped) io.err(`[eval] skipped ${s.tasks} task(s) on ${s.app}: ${s.why}\n`);
  const records: TaskRecord[] = [];
  for (const [i, task] of set.tasks.entries()) {
    const rec = await runTask(core, set.apps.get(task.set)!, task, opts, opts.runs, render ? { render, log: io.err } : undefined);
    records.push(rec);
    io.err(`[eval] ${i + 1}/${set.tasks.length} ${task.id}: ${rec.pass ? "pass" : `fail (${rec.why})`}\n`);
  }
  const report = summarize(records, agentLabel, opts.model ?? null);
  const table = renderTable(report);
  mkdirSync(opts.out, { recursive: true });
  writeFileSync(join(opts.out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(opts.out, "report.md"), `${table}\n`);
  io.out(`${table}\n`);
  io.err(`[eval] report.json and report.md in ${opts.out}; one run directory per task in ${opts.runs}\n`);
  let code = 0;
  if (opts.baseline && !opts.updateBaseline) {
    if (!existsSync(opts.baseline)) io.out(`No baseline at ${opts.baseline}: nothing to compare with.\n`);
    else {
      const baseline = JSON.parse(readFileSync(opts.baseline, "utf8")) as EvalReport;
      const cmp = compare(baseline, report);
      io.out(
        `### Against the baseline (${baseline.summary.agent}, ${baseline.summary.passed}/${baseline.summary.tasks})\n\n${cmp.lines.map((l) => `- ${l}`).join("\n")}\n`,
      );
      if (cmp.worse.length) code = 1;
    }
  }
  if (!opts.baseline && !opts.updateBaseline && !argv.includes("--no-baseline"))
    io.out(`No committed baseline for ${opts.tasks}: pass --baseline <file> to compare.\n`);
  if (opts.updateBaseline && opts.baseline) {
    const target = opts.baseline;
    // Timing and tokens vary run to run; the baseline keeps them at zero so a re-run with the same agent is no diff.
    const stable: EvalReport = summarize(
      records.map((r) => ({ ...r, durationMs: 0 })),
      agentLabel,
      opts.model ?? null,
    );
    writeFileSync(target, `${JSON.stringify(stable, null, 2)}\n`);
    io.err(`[eval] baseline written to ${target}\n`);
  }
  return code;
}
