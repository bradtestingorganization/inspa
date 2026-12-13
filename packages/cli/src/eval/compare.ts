/**
 * `inspa eval compare <runA> <runB>` (#1752, master doc › PM-Specs-QH › QH-2b): two eval runs side by side.
 *
 * Reads only the per-task run directories (`<runs>/<task>/result.json`, the contract settled on #1504 / #1528), never
 * `report.json` and never an agent. Tasks are matched by their directory name, so a task whose result.json can't be
 * read still lines up with the other run. Per task and per score: A → B, the delta, and better / same / worse with a
 * noise band; the task's verdict is worse when any score is worse, else better when any is better, else same.
 *
 * Scores: `landed` and `typecheck` exact (true is better), `checkPass` ordinal (clean > retried > marked > skipped),
 * `onSystem` and `critics` within ±0.05 (higher is better), `costUsd` and `ms` within ±15% (lower is better). A score
 * missing on either side (`typecheck`, `critics` and `costUsd` are optional in result.json today) shows `-` and does
 * not count. Exit code 1 when a task regresses on landed or typecheck, 2 on a usage error, else 0.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export const COMPARE_HELP = `Usage: inspa eval compare <runA> <runB> [--json]
                          [--band-onsystem <n>] [--band-critics <n>] [--band-cost <pct>] [--band-time <pct>]

Compares two inspa eval runs task by task. <runA> and <runB> are runs directories
(<runs>/<task>/result.json) or an eval --out directory that holds runs/.
Per task and per score (landed, typecheck, check pass, on-system, critics, cost, time):
A → B, the delta, and better / same / worse within a noise band. Tasks in one run only
and tasks whose result.json can't be read are listed, never dropped.

  --json                 Print the same table as JSON.
  --band-onsystem <n>    On-system noise band, absolute (default 0.05).
  --band-critics <n>     Critics noise band, absolute (default 0.05).
  --band-cost <pct>      Cost noise band, relative (default 15%).
  --band-time <pct>      Time noise band, relative (default 15%).

Exit code 1 when any task regresses on landed or typecheck, 2 on a usage error.
`;

export class CompareUsageError extends Error {}

export interface Bands {
  onSystem: number;
  critics: number;
  /** Relative, as a share (0.15 = 15%). */
  cost: number;
  /** Relative, as a share (0.15 = 15%). */
  time: number;
}

export const DEFAULT_BANDS: Bands = { onSystem: 0.05, critics: 0.05, cost: 0.15, time: 0.15 };

/** The scores read from one task's result.json (null: not recorded). */
export interface TaskScores {
  landed: boolean;
  typecheck: boolean | null;
  checkPass: "clean" | "retried" | "marked" | "skipped" | null;
  onSystem: number | null;
  critics: number | null;
  costUsd: number | null;
  ms: number;
}

export type TaskRead = { ok: true; task: string; scores: TaskScores } | { ok: false; path: string; why: string };

export const SCORE_NAMES = ["landed", "typecheck", "checkPass", "onSystem", "critics", "costUsd", "ms"] as const;
export type ScoreName = (typeof SCORE_NAMES)[number];
const LABEL: Record<ScoreName, string> = {
  landed: "landed",
  typecheck: "typecheck",
  checkPass: "check pass",
  onSystem: "on-system",
  critics: "critics",
  costUsd: "cost",
  ms: "time",
};

export type Verdict = "better" | "same" | "worse";

export interface ScoreDiff {
  score: ScoreName;
  a: string;
  b: string;
  /** `+0.07`, `+32%`, or `` when there is nothing to subtract. */
  delta: string;
  /** null when either side has no value. */
  verdict: Verdict | null;
}

export interface CompareRow {
  task: string;
  /** `only-a` / `only-b`: the task ran in one run only; `unreadable`: a result.json could not be read. */
  status: "compared" | "only-a" | "only-b" | "unreadable";
  verdict: Verdict | null;
  scores: ScoreDiff[];
  /** For `unreadable`: which side, the path (relative to the current directory) and why. */
  unreadable: Array<{ side: "A" | "B"; path: string; why: string }>;
  /** A landed or typecheck regression (what sets exit code 1), as `landed → not landed`. */
  gating: string[];
}

export interface CompareResult {
  a: string;
  b: string;
  bands: Bands;
  rows: CompareRow[];
  counts: { better: number; same: number; worse: number; onlyA: number; onlyB: number; unreadable: number };
  summary: string;
  regressed: boolean;
}

const CHECK_PASS = ["clean", "retried", "marked", "skipped"] as const;
const CHECK_RANK: Record<string, number> = { clean: 3, retried: 2, marked: 1, skipped: 0 };

const share = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

/** One task directory's result.json, checked; `cwd` makes the reported path relative. */
export function readTask(dir: string, cwd: string): TaskRead {
  const file = join(dir, "result.json");
  const path = relative(cwd, file) || file;
  if (!existsSync(file)) return { ok: false, path, why: "no result.json" };
  let r: Record<string, unknown>;
  try {
    r = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    // Not the parser's message: its wording changes between Node versions.
    return { ok: false, path, why: "not valid JSON" };
  }
  const errs: string[] = [];
  if (!r || typeof r !== "object" || Array.isArray(r)) return { ok: false, path, why: "not a JSON object" };
  if (r["schemaVersion"] !== 1) errs.push("schemaVersion must be 1");
  if (typeof r["landed"] !== "boolean") errs.push("landed must be a boolean");
  const cp = r["checkPass"] ?? null;
  if (cp !== null && !(CHECK_PASS as readonly unknown[]).includes(cp)) errs.push(`checkPass is one of ${CHECK_PASS.join(", ")} or null`);
  const onSystem = r["onSystem"] ?? null;
  if (onSystem !== null && !share(onSystem)) errs.push("onSystem is a share 0..1 or null");
  const critics = r["critics"] ?? null;
  if (critics !== null && !share(critics)) errs.push("critics is a share 0..1 or null");
  const typecheck = r["typecheck"] ?? null;
  if (typecheck !== null && typeof typecheck !== "boolean") errs.push("typecheck is a boolean or null");
  const cost = r["costUsd"] ?? null;
  if (cost !== null && !(typeof cost === "number" && Number.isFinite(cost) && cost >= 0)) errs.push("costUsd is a number or null");
  const ms = r["ms"];
  if (!(typeof ms === "number" && Number.isFinite(ms) && ms >= 0)) errs.push("ms is a duration");
  if (errs.length) return { ok: false, path, why: errs.join("; ") };
  return {
    ok: true,
    task: typeof r["task"] === "string" ? (r["task"] as string) : "",
    scores: {
      landed: r["landed"] as boolean,
      typecheck: typecheck as boolean | null,
      checkPass: cp as TaskScores["checkPass"],
      onSystem: onSystem as number | null,
      critics: critics as number | null,
      costUsd: cost as number | null,
      ms: ms as number,
    },
  };
}

/** The runs directory a CLI argument names: itself, or its `runs/` (an eval `--out` directory). */
export function runsDirOf(arg: string): string {
  const runs = join(arg, "runs");
  if (!existsSync(join(arg, "result.json")) && existsSync(runs) && statSync(runs).isDirectory()) return runs;
  return arg;
}

/** Each task directory in a runs directory, by name. */
export function readRun(runs: string, cwd: string): Map<string, TaskRead> {
  if (!existsSync(runs) || !statSync(runs).isDirectory()) throw new CompareUsageError(`no runs directory at ${runs}`);
  const out = new Map<string, TaskRead>();
  for (const name of readdirSync(runs).sort()) {
    const dir = join(runs, name);
    if (!statSync(dir).isDirectory()) continue;
    out.set(name, readTask(dir, cwd));
  }
  return out;
}

const fix2 = (n: number) => n.toFixed(2);
const signed = (n: number, f: (n: number) => string) => (n > 0 ? `+${f(n)}` : n < 0 ? `-${f(-n)}` : f(0));
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const usd = (n: number) => `$${n.toFixed(3)}`;

function diffScore(score: ScoreName, a: TaskScores, b: TaskScores, bands: Bands): ScoreDiff {
  const none = (x: string, y: string): ScoreDiff => ({ score, a: x, b: y, delta: "", verdict: null });
  switch (score) {
    case "landed":
    case "typecheck": {
      const x = a[score];
      const y = b[score];
      const word = (v: boolean | null) => (v === null ? "-" : score === "landed" ? (v ? "landed" : "not landed") : v ? "pass" : "fail");
      if (x === null || y === null) return none(word(x), word(y));
      return { score, a: word(x), b: word(y), delta: "", verdict: x === y ? "same" : y ? "better" : "worse" };
    }
    case "checkPass": {
      const x = a.checkPass;
      const y = b.checkPass;
      if (x === null || y === null) return none(x ?? "-", y ?? "-");
      const d = CHECK_RANK[y]! - CHECK_RANK[x]!;
      return { score, a: x, b: y, delta: "", verdict: d === 0 ? "same" : d > 0 ? "better" : "worse" };
    }
    case "onSystem":
    case "critics": {
      const x = a[score];
      const y = b[score];
      if (x === null || y === null) return none(x === null ? "-" : fix2(x), y === null ? "-" : fix2(y));
      const d = Math.round((y - x) * 1000) / 1000;
      const band = score === "onSystem" ? bands.onSystem : bands.critics;
      return { score, a: fix2(x), b: fix2(y), delta: signed(d, fix2), verdict: Math.abs(d) <= band ? "same" : d > 0 ? "better" : "worse" };
    }
    case "costUsd":
    case "ms": {
      const x = a[score];
      const y = b[score];
      const f = score === "ms" ? secs : usd;
      if (x === null || y === null) return none(x === null ? "-" : f(x), y === null ? "-" : f(y));
      const band = score === "ms" ? bands.time : bands.cost;
      if (x === 0) return { score, a: f(x), b: f(y), delta: y === 0 ? "0%" : "new", verdict: y === 0 ? "same" : "worse" };
      const rel = (y - x) / x;
      const pctText = `${signed(Math.round(rel * 100), String)}%`;
      return { score, a: f(x), b: f(y), delta: pctText, verdict: Math.abs(rel) <= band + 1e-9 ? "same" : rel < 0 ? "better" : "worse" };
    }
  }
}

/** Compares two runs directories (already resolved with {@link runsDirOf}). */
export function compareRuns(runsA: string, runsB: string, bands: Bands = DEFAULT_BANDS, cwd = process.cwd()): CompareResult {
  const A = readRun(runsA, cwd);
  const B = readRun(runsB, cwd);
  const names = [...new Set([...A.keys(), ...B.keys()])].sort();
  const rows: CompareRow[] = [];
  for (const name of names) {
    const a = A.get(name);
    const b = B.get(name);
    const base = { task: name, verdict: null, scores: [], unreadable: [], gating: [] };
    if (!a || !b) {
      rows.push({ ...base, status: a ? "only-a" : "only-b" });
      continue;
    }
    if (!a.ok || !b.ok) {
      const unreadable: CompareRow["unreadable"] = [];
      if (!a.ok) unreadable.push({ side: "A", path: a.path, why: a.why });
      if (!b.ok) unreadable.push({ side: "B", path: b.path, why: b.why });
      rows.push({ ...base, status: "unreadable", unreadable });
      continue;
    }
    const scores = SCORE_NAMES.map((s) => diffScore(s, a.scores, b.scores, bands));
    const verdicts = scores.map((s) => s.verdict);
    const verdict: Verdict = verdicts.includes("worse") ? "worse" : verdicts.includes("better") ? "better" : "same";
    const gating = scores
      .filter((s) => (s.score === "landed" || s.score === "typecheck") && s.verdict === "worse")
      .map((s) => (s.score === "landed" ? `${s.a} → ${s.b}` : `${LABEL[s.score]} ${s.a} → ${s.b}`));
    rows.push({ ...base, task: a.task || name, status: "compared", verdict, scores, gating });
  }
  const counts = {
    better: rows.filter((r) => r.verdict === "better").length,
    same: rows.filter((r) => r.verdict === "same").length,
    worse: rows.filter((r) => r.verdict === "worse").length,
    onlyA: rows.filter((r) => r.status === "only-a").length,
    onlyB: rows.filter((r) => r.status === "only-b").length,
    unreadable: rows.filter((r) => r.status === "unreadable").length,
  };
  const gated = rows.filter((r) => r.gating.length);
  const extra = [
    counts.onlyA ? `${counts.onlyA} only in A` : "",
    counts.onlyB ? `${counts.onlyB} only in B` : "",
    counts.unreadable ? `${counts.unreadable} unreadable` : "",
  ].filter(Boolean);
  const summary =
    `${counts.better} better · ${counts.same} same · ${counts.worse} worse` +
    (gated.length ? ` (${gated.map((r) => `${r.task} ${r.gating.join(", ")}`).join("; ")})` : "") +
    (extra.length ? ` · ${extra.join(" · ")}` : "");
  return { a: relative(cwd, runsA) || runsA, b: relative(cwd, runsB) || runsB, bands, rows, counts, summary, regressed: gated.length > 0 };
}

const cell = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");

/** The Markdown table: one row per task, each score as `A → B (delta)` with ▲ better / ▼ worse marks. */
export function renderCompare(r: CompareResult): string {
  const mark = (v: Verdict | null) => (v === "better" ? " ▲" : v === "worse" ? " ▼" : "");
  const scoreCell = (s: ScoreDiff) => (s.a === "-" && s.b === "-" ? "-" : `${s.a} → ${s.b}${s.delta ? ` (${s.delta})` : ""}${mark(s.verdict)}`);
  const pctBand = (n: number) => `±${Math.round(n * 100)}%`;
  const lines = [
    `## inspa eval compare: ${r.a} → ${r.b}`,
    "",
    `Noise bands: landed and typecheck exact, check pass by rank, on-system ±${r.bands.onSystem}, critics ±${r.bands.critics}, cost ${pctBand(r.bands.cost)}, time ${pctBand(r.bands.time)}.`,
    "",
    `| Task | Verdict | ${SCORE_NAMES.map((s) => LABEL[s][0]!.toUpperCase() + LABEL[s].slice(1)).join(" | ")} |`,
    `| --- | --- | ${SCORE_NAMES.map(() => "---").join(" | ")} |`,
  ];
  for (const row of r.rows) {
    if (row.status === "compared")
      lines.push(
        `| \`${cell(row.task)}\` | ${row.verdict === "same" ? "same" : `**${row.verdict}**`} | ${row.scores.map((s) => cell(scoreCell(s))).join(" | ")} |`,
      );
  }
  const onlyA = r.rows.filter((x) => x.status === "only-a").map((x) => `\`${x.task}\``);
  const onlyB = r.rows.filter((x) => x.status === "only-b").map((x) => `\`${x.task}\``);
  const unreadable = r.rows.filter((x) => x.status === "unreadable");
  if (onlyA.length || onlyB.length || unreadable.length) lines.push("");
  if (onlyA.length) lines.push(`Only in A (${onlyA.length}): ${onlyA.join(", ")}.`);
  if (onlyB.length) lines.push(`Only in B (${onlyB.length}): ${onlyB.join(", ")}.`);
  for (const x of unreadable) lines.push(`Unreadable: \`${x.task}\`: ${x.unreadable.map((u) => `${u.side} ${u.path} (${u.why})`).join("; ")}.`);
  lines.push("", r.summary, "");
  return lines.join("\n");
}

function parseBand(name: string, raw: string, relativeBand: boolean): number {
  const pct = raw.endsWith("%");
  const n = Number(pct ? raw.slice(0, -1) : raw);
  if (!Number.isFinite(n) || n < 0) throw new CompareUsageError(`${name} needs a number ≥ 0 (got ${raw})`);
  // A relative band reads `15%`, `15` or `0.15`; an absolute one reads `0.05`.
  if (relativeBand) return pct || n > 1 ? n / 100 : n;
  return pct ? n / 100 : n;
}

export interface CompareOptions {
  a: string;
  b: string;
  json: boolean;
  bands: Bands;
  help: boolean;
}

export function parseCompareArgs(argv: readonly string[], cwd: string): CompareOptions {
  const bands = { ...DEFAULT_BANDS };
  const pos: string[] = [];
  let json = false;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i]!;
    const eq = raw.startsWith("--") ? raw.indexOf("=") : -1;
    const name = eq > 0 ? raw.slice(0, eq) : raw;
    const value = (): string => {
      if (eq > 0) return raw.slice(eq + 1);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) throw new CompareUsageError(`${name} needs a value`);
      i++;
      return next;
    };
    if (name === "-h" || name === "--help") help = true;
    else if (name === "--json") json = true;
    else if (name === "--band-onsystem") bands.onSystem = parseBand(name, value(), false);
    else if (name === "--band-critics") bands.critics = parseBand(name, value(), false);
    else if (name === "--band-cost") bands.cost = parseBand(name, value(), true);
    else if (name === "--band-time") bands.time = parseBand(name, value(), true);
    else if (raw.startsWith("-")) throw new CompareUsageError(`unknown argument ${raw}`);
    else pos.push(raw);
  }
  if (!help && pos.length !== 2) throw new CompareUsageError(`needs two runs, A and B (got ${pos.length})`);
  return { a: resolve(cwd, pos[0] ?? "."), b: resolve(cwd, pos[1] ?? "."), json, bands, help };
}

export async function runCompare(argv: readonly string[], io: { out: (t: string) => void; err: (t: string) => void }, cwd: string): Promise<number> {
  let result: CompareResult;
  let opts: CompareOptions;
  try {
    opts = parseCompareArgs(argv, cwd);
    if (opts.help) {
      io.out(COMPARE_HELP);
      return 0;
    }
    result = compareRuns(runsDirOf(opts.a), runsDirOf(opts.b), opts.bands, cwd);
  } catch (e) {
    if (e instanceof CompareUsageError) {
      io.err(`${e.message}\n\n${COMPARE_HELP}`);
      return 2;
    }
    throw e;
  }
  io.out(opts.json ? `${JSON.stringify(result, null, 2)}\n` : renderCompare(result));
  return result.regressed ? 1 : 0;
}
