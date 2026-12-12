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
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compare, renderTable, summarize, taskRecord, type EvalEvent, type EvalReport, type EvalTask, type TaskRecord } from "./score.js";

export const EVAL_AGENTS = ["fake", "claude", "openai", "cursor"] as const;
export const FAKE_MODES = ["wrong-element", "off-token", "bad"] as const;
export type FakeMode = (typeof FAKE_MODES)[number];

/** The committed task set and baseline, beside the package (`packages/cli/eval/`): not published, run from the repo. */
export const EVAL_DIR = fileURLToPath(new URL("../../eval/", import.meta.url));
export const DEFAULT_TASKS = join(EVAL_DIR, "tasks.json");
export const DEFAULT_BASELINE = join(EVAL_DIR, "baseline.json");

export const EVAL_HELP = `Usage: inspa eval [--agent fake|claude|openai|cursor] [--model <id>] [--tasks <file>]
                  [--only <id,...>] [--fake-mode wrong-element|off-token|bad]
                  [--out <dir>] [--baseline <file> | --no-baseline] [--update-baseline]

Runs a fixed task set (the 50 gate 11 prompts on the Ledgerly demo) through inspa with an agent,
one edit per task on a fresh copy of the app, with the check pass on. Each task records whether
it landed, landed on the element it was aimed at, the check pass's verdict, the on-system score,
contrast findings, files touched outside the element's file, time and tokens.

Writes report.json and report.md to --out (default: .inspa/eval), prints the table, and
compares with the committed baseline (packages/cli/eval/baseline.json): what got better or
worse. Exit code 1 when a task that passed in the baseline fails now.

  --agent <name>        The adapter (default: fake). A real agent costs money and a key;
                        it is refused when CI is set.
  --model <id>          The model to ask the adapter for (default: its own).
  --tasks <file>        Another task set (default: packages/cli/eval/tasks.json).
  --only <id,...>       Only these tasks.
  --fake-mode <mode>    Make the fake agent bad on purpose: wrong-element (edits elsewhere
                        in the file), off-token (ignores the check's findings), bad (both).
  --out <dir>           Where to write the report.
  --baseline <file>     Compare with this report instead of the committed one.
  --no-baseline         Don't compare.
  --update-baseline     Write this run's report.json as the baseline.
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
  updateBaseline: boolean;
  help: boolean;
}

export function parseEvalArgs(argv: readonly string[], cwd: string): EvalOptions {
  const opts: EvalOptions = {
    agent: "fake",
    tasks: DEFAULT_TASKS,
    out: resolve(cwd, ".inspa", "eval"),
    baseline: DEFAULT_BASELINE,
    updateBaseline: false,
    help: false,
  };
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
      case "--baseline":
        opts.baseline = resolve(cwd, value());
        break;
      case "--no-baseline":
        opts.baseline = null;
        break;
      case "--update-baseline":
        opts.updateBaseline = true;
        break;
      default:
        throw new EvalUsageError(`unknown argument ${raw}`);
    }
  }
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
}

const ELEMENT_RE = /^[\w./-]+\.(tsx|jsx|ts|js):\d+:\d+$/;

/**
 * The task set: `{ schemaVersion: 1, sets: [{ name, prompts, app }] }`, each `prompts` a gate 11 prompts file
 * (`scripts/gate11/prompts.json`'s shape) and `app` the folder its tasks run on, both relative to the task file.
 * A prompt's `agent` (`fake:stubborn`) is the fake agent's behaviour for gate 11; the eval sends every agent the
 * same prompt and leaves bad behaviour to `--fake-mode`.
 */
export function loadTaskSet(file: string): TaskSet {
  let cfg: { schemaVersion?: unknown; sets?: Array<{ name?: unknown; prompts?: unknown; app?: unknown }> };
  try {
    cfg = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new EvalUsageError(`can't read the task set ${file}: ${(e as Error).message}`);
  }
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
  return { apps, tasks };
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

/** What the runner needs from `@inspa/core` (injected in tests). */
export interface EvalCore {
  runEdit(opts: { root: string; selection: { src: string }; prompt: string; agent: unknown; checkPass: boolean; timeoutMs: number }): {
    result: Promise<unknown>;
  };
  getAgent(name: string, opts?: { model?: string }): unknown;
}

/** One task: a fresh copy, one runEdit with the check pass on, the record, the copy removed. */
export async function runTask(core: EvalCore, appDir: string, task: EvalTask, opts: Pick<EvalOptions, "agent" | "model" | "fakeMode">): Promise<TaskRecord> {
  const dir = freshCopy(appDir);
  const t0 = Date.now();
  let source: string | null;
  try {
    source = readFileSync(join(dir, task.target.file), "utf8");
  } catch {
    source = null;
  }
  let event: EvalEvent | null;
  try {
    const job = core.runEdit({
      root: dir,
      selection: { src: task.target.element },
      prompt: promptFor(task, opts.fakeMode),
      agent: core.getAgent(opts.agent, opts.model ? { model: opts.model } : {}),
      checkPass: true,
      timeoutMs: 5 * 60_000,
    });
    event = (await job.result) as EvalEvent;
  } catch (e) {
    event = { type: "error", message: (e as Error)?.message ?? String(e) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const rec = taskRecord(task, event, source);
  return rec.durationMs ? rec : { ...rec, durationMs: Date.now() - t0 };
}

export interface EvalIO {
  out: (text: string) => void;
  err: (text: string) => void;
}

export async function runEval(argv: readonly string[], io: EvalIO, cwd: string, deps: { core?: EvalCore; env?: NodeJS.ProcessEnv } = {}): Promise<number> {
  let opts: EvalOptions;
  let set: TaskSet;
  try {
    opts = parseEvalArgs(argv, cwd);
    if (opts.help) {
      io.out(EVAL_HELP);
      return 0;
    }
    checkAgentAllowed(opts.agent, deps.env ?? process.env);
    set = loadTaskSet(opts.tasks);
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
  const records: TaskRecord[] = [];
  for (const [i, task] of set.tasks.entries()) {
    const rec = await runTask(core, set.apps.get(task.set)!, task, opts);
    records.push(rec);
    io.err(`[eval] ${i + 1}/${set.tasks.length} ${task.id}: ${rec.pass ? "pass" : `fail (${rec.why})`}\n`);
  }
  const report = summarize(records, agentLabel, opts.model ?? null);
  const table = renderTable(report);
  mkdirSync(opts.out, { recursive: true });
  writeFileSync(join(opts.out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(opts.out, "report.md"), `${table}\n`);
  io.out(`${table}\n`);
  io.err(`[eval] report.json and report.md in ${opts.out}\n`);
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
  if (opts.updateBaseline) {
    const target = opts.baseline ?? DEFAULT_BASELINE;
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
