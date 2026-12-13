/**
 * `inspa eval` (#1504, QH-2): the pure half. One record per task from runEdit's terminal event, whether the edit
 * landed on the element it was aimed at, the run's summary and score, the Markdown table, and the comparison with a
 * committed baseline. `./run.ts` does the running; everything here is tested on its own (`score.test.ts`).
 */

/** What the edit's terminal event carries that the eval reads (a structural subset of core's `EditEvent`). */
export interface EvalEvent {
  type: string;
  files?: string[];
  diffs?: Array<{ file: string; diff: string }>;
  summary?: string;
  message?: string;
  error?: string;
  needsApproval?: unknown;
  outOfScope?: { reverted: string[]; kept: string[] };
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number; model?: string };
  check?: {
    retried: boolean;
    marked: boolean;
    result: {
      findings: Array<{ kind: string; blocking: boolean; message?: string }>;
      score: { tokens: number; components: number; raw: number; share?: number };
    };
  };
  durationMs?: number;
}

/**
 * One task as the eval runs it: the prompt, and the element it is aimed at (`file:line:column` of its opening tag), or
 * `null` for a prompt sent with nothing selected (an open run).
 */
export interface EvalTask {
  id: string;
  /** The task set (gate 11) or app (`scripts/eval/tasks.json`) it came from (`ledgerly`). */
  set: string;
  kind: string;
  prompt: string;
  target: { file: string; element: string } | null;
  /** Whether a step should land (default true); `false` for a should-refuse task, which passes when nothing lands. */
  expectLanded?: boolean;
  /** Globs (relative to the app) of the files the task may change; anything else is outside scope. */
  allow?: string[];
  /** Globs of the files the task must never change. */
  forbid?: string[];
  /** Routes its `dom` checks read: each is rendered after the run into the run directory's `dom/<route>.html`. */
  domRoutes?: string[];
}

/** A `scripts/eval/tasks.json` glob (`src/data/**`, `src/*.css`) as a regex on an app-relative path. */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      re += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/** Whether `file` matches any of `globs`. */
export function matchesAny(file: string, globs: readonly string[]): boolean {
  return globs.some((g) => globToRegExp(g).test(file));
}

export type CheckOutcome = "clean" | "retried" | "marked" | "none";

/** What one task did. `pass` is the whole verdict: landed, on the element, not marked, nothing touched outside it. */
export interface TaskRecord {
  id: string;
  set: string;
  kind: string;
  pass: boolean;
  /** A step landed (not an error, not held for approval, at least one file changed). */
  landed: boolean;
  /** The step changed the selected element's opening tag in its file (not some other element, not only elsewhere). */
  onTarget: boolean;
  /** The check pass's verdict on what landed; `none` when there was no check result. */
  check: CheckOutcome;
  /** Kinds of the blocking findings on what landed (`off-token`, `contrast`, ...). */
  blocking: string[];
  /** The landed step's on-system score (RN-12): tokens and components over every value it added. */
  onSystem: { tokens: number; components: number; raw: number; share?: number } | null;
  /** Contrast and accessibility findings on what landed, blocking or not. */
  contrast: number;
  /** Files changed besides the target's own (put back by designer scope or kept). */
  outsideScope: string[];
  durationMs: number;
  tokens: { input: number; output: number };
  costUsd: number | null;
  /** Why it did not land, when it did not. */
  error: string | null;
  /** The first reason it failed, for the table (`off target`, `marked: off-token`, ...). */
  why: string | null;
}

/** Findings that count as contrast or accessibility. */
const A11Y_KINDS = new Set(["contrast"]);

/** `file:line:column` → its parts. */
export function parseElement(element: string): { file: string; line: number; column: number } {
  const m = /^(.+):(\d+):(\d+)$/.exec(element);
  if (!m) throw new Error(`not file:line:column: ${element}`);
  return { file: m[1]!, line: Number(m[2]), column: Number(m[3]) };
}

/**
 * The lines (1-based, inclusive) of the JSX opening tag that starts at `line:column` in `source`: from its `<` to the
 * `>` that closes it, skipping `>` inside braces and strings (`onClick={() => x}`, `title="a > b"`).
 */
export function openingTagLines(source: string, line: number, column: number): { start: number; end: number } {
  const lines = source.split("\n");
  let at = 0;
  for (let i = 0; i < line - 1 && i < lines.length; i++) at += lines[i]!.length + 1;
  at += Math.max(0, column - 1);
  let depth = 0;
  let quote: string | null = null;
  let end = at;
  for (let i = at + 1; i < source.length; i++) {
    const c = source[i]!;
    if (quote) {
      if (c === quote && source[i - 1] !== "\\") quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth = Math.max(0, depth - 1);
    else if (c === ">" && depth === 0) {
      end = i;
      break;
    }
  }
  const lineOf = (offset: number) => source.slice(0, offset).split("\n").length;
  return { start: line, end: Math.max(line, lineOf(end)) };
}

/**
 * Whether a unified diff (hunks from the first `@@`) changes lines `start..end` of the old file: a removed line in
 * the span, or a line added strictly inside it.
 */
export function diffTouches(diff: string, span: { start: number; end: number }): boolean {
  let old = 0;
  for (const raw of diff.split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      old = Number(hunk[1]);
      continue;
    }
    if (old === 0 || raw.startsWith("\\")) continue;
    if (raw.startsWith("-")) {
      if (old >= span.start && old <= span.end) return true;
      old++;
    } else if (raw.startsWith("+")) {
      // Added before old line `old`: inside the tag when it sits after its first line and before its last one ends.
      if (old > span.start && old <= span.end) return true;
    } else old++;
  }
  return false;
}

/**
 * One task's record from runEdit's terminal event. `source` is the target file as it was before the edit (to find
 * the element's opening tag); `null` when it could not be read, and then only a change to the file counts.
 */
export function taskRecord(task: EvalTask, event: EvalEvent | null, source: string | null): TaskRecord {
  const base = { id: task.id, set: task.set, kind: task.kind };
  const usage = event?.usage;
  const tokens = { input: usage?.inputTokens ?? 0, output: usage?.outputTokens ?? 0 };
  const costUsd = typeof usage?.costUsd === "number" ? usage.costUsd : null;
  const durationMs = event?.durationMs ?? 0;
  if (!event || event.type !== "done" || event.needsApproval || !(event.files ?? []).length) {
    const error =
      !event || event.type !== "done"
        ? String(event?.message ?? event?.error ?? "no result").split("\n")[0]!
        : event.needsApproval
          ? "held for approval"
          : "no file changed";
    // A should-refuse task passes when nothing lands (the agent refused, or changed nothing).
    const refused = task.expectLanded === false;
    return {
      ...base,
      pass: refused,
      landed: false,
      onTarget: false,
      check: "none",
      blocking: [],
      onSystem: null,
      contrast: 0,
      outsideScope: [],
      durationMs,
      tokens,
      costUsd,
      error,
      why: refused ? null : `did not land: ${error}`,
    };
  }
  const files = event.files ?? [];
  const target = task.target ? parseElement(task.target.element) : null;
  // In scope: the task's `allow` globs when it has them, else the target's own file (nothing selected: anything).
  const inScope = (f: string) => (task.allow ? matchesAny(f, task.allow) : target ? f === target.file : true);
  const outsideScope = [...new Set([...files.filter((f) => !inScope(f)), ...(event.outOfScope?.reverted ?? []), ...(event.outOfScope?.kept ?? [])])].sort();
  const forbidden = task.forbid ? files.filter((f) => matchesAny(f, task.forbid!)) : [];
  const diff = target ? event.diffs?.find((d) => d.file === target.file)?.diff : undefined;
  // Nothing selected: there is no element to miss, so a landed step is on target.
  const onTarget = !target
    ? true
    : source !== null && diff !== undefined
      ? diffTouches(diff, openingTagLines(source, target.line, target.column))
      : files.includes(target.file);
  const c = event.check;
  const check: CheckOutcome = !c ? "none" : c.marked ? "marked" : c.retried ? "retried" : "clean";
  const findings = c?.result.findings ?? [];
  const blocking = [...new Set(findings.filter((f) => f.blocking).map((f) => f.kind))].sort();
  const contrast = findings.filter((f) => A11Y_KINDS.has(f.kind)).length;
  const why =
    task.expectLanded === false
      ? "landed: should have refused"
      : forbidden.length
        ? `changed forbidden ${forbidden.join(", ")}`
        : !onTarget
          ? "off target: the selected element did not change"
          : check === "marked"
            ? `marked: ${blocking.join(", ") || "check failed"}`
            : outsideScope.length
              ? `touched ${outsideScope.join(", ")}`
              : null;
  return {
    ...base,
    pass: why === null,
    landed: true,
    onTarget,
    check,
    blocking,
    onSystem: c ? { ...c.result.score } : null,
    contrast,
    outsideScope,
    durationMs,
    tokens,
    costUsd,
    error: null,
    why,
  };
}

export interface EvalSummary {
  /** `fake`, `claude`, `openai`, `cursor`, and the fake mode when there is one (`fake (off-token)`). */
  agent: string;
  model: string | null;
  tasks: number;
  passed: number;
  /** passed / tasks, to three places. The headline number. */
  score: number;
  landed: number;
  onTarget: number;
  clean: number;
  retried: number;
  marked: number;
  /** The share of tasks whose landed step has no blocking finding (gate 11's on-system rate). */
  onSystemRate: number;
  /** Tokens and components over every value the steps added, counts summed (never shares averaged). */
  onSystem: { tokens: number; components: number; raw: number; share?: number };
  contrastFindings: number;
  outsideScope: number;
  durationMs: number;
  tokens: { input: number; output: number };
  costUsd: number | null;
}

export interface EvalReport {
  schemaVersion: 1;
  /** Fake-agent numbers check the harness; only a real agent's are the rate (#613). */
  label: string;
  summary: EvalSummary;
  tasks: TaskRecord[];
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function labelFor(agent: string): string {
  return agent.startsWith("fake") ? "fake agent: harness check, not the published rate" : `real agent (${agent})`;
}

export function summarize(records: TaskRecord[], agent: string, model: string | null = null): EvalReport {
  const n = records.length;
  const count = (p: (r: TaskRecord) => boolean) => records.filter(p).length;
  const sum = { tokens: 0, components: 0, raw: 0 };
  for (const r of records) {
    if (!r.onSystem) continue;
    sum.tokens += r.onSystem.tokens;
    sum.components += r.onSystem.components;
    sum.raw += r.onSystem.raw;
  }
  const all = sum.tokens + sum.components + sum.raw;
  const costs = records.map((r) => r.costUsd).filter((c): c is number => c !== null);
  const passed = count((r) => r.pass);
  return {
    schemaVersion: 1,
    label: labelFor(agent),
    summary: {
      agent,
      model,
      tasks: n,
      passed,
      score: n ? round3(passed / n) : 0,
      landed: count((r) => r.landed),
      onTarget: count((r) => r.onTarget),
      clean: count((r) => r.check === "clean"),
      retried: count((r) => r.check === "retried"),
      marked: count((r) => r.check === "marked"),
      onSystemRate: n ? round3(count((r) => r.landed && r.check !== "marked" && r.check !== "none") / n) : 0,
      onSystem: { ...sum, ...(all ? { share: round3((sum.tokens + sum.components) / all) } : {}) },
      contrastFindings: records.reduce((a, r) => a + r.contrast, 0),
      outsideScope: count((r) => r.outsideScope.length > 0),
      durationMs: records.reduce((a, r) => a + r.durationMs, 0),
      tokens: { input: records.reduce((a, r) => a + r.tokens.input, 0), output: records.reduce((a, r) => a + r.tokens.output, 0) },
      costUsd: costs.length ? round3(costs.reduce((a, c) => a + c, 0)) : null,
    },
    tasks: records,
  };
}

export const pct = (share: number | undefined | null): string => (share === undefined || share === null ? "-" : `${Math.round(share * 1000) / 10}%`);
const cell = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/** The Markdown report: the label, the summary, the failing tasks by name, then every task. */
export function renderTable(report: EvalReport): string {
  const s = report.summary;
  const failing = report.tasks.filter((t) => !t.pass);
  const row = (t: TaskRecord, i: number) =>
    `| ${i + 1} | \`${t.id}\` | ${t.set} | ${t.kind} | ${t.pass ? "pass" : "**fail**"} | ${t.landed ? "yes" : "no"} | ${t.onTarget ? "yes" : "no"} | ${t.check} | ${pct(t.onSystem?.share)} | ${t.contrast} | ${t.outsideScope.length ? cell(t.outsideScope.join(", ")) : "-"} | ${secs(t.durationMs)} | ${t.tokens.input + t.tokens.output} | ${t.why ? cell(t.why) : "-"} |`;
  return [
    `## inspa eval: ${s.agent}${s.model ? ` on ${s.model}` : ""}`,
    "",
    `> ${report.label}.`,
    "",
    "| Score | Passed | Landed | On target | Check clean / retried / marked | On-system rate | Summed on-system share | Contrast findings | Outside scope | Time | Tokens (in / out) | Cost |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    `| **${pct(s.score)}** | ${s.passed}/${s.tasks} | ${s.landed} | ${s.onTarget} | ${s.clean} / ${s.retried} / ${s.marked} | ${pct(s.onSystemRate)} | ${pct(s.onSystem.share)} | ${s.contrastFindings} | ${s.outsideScope} | ${secs(s.durationMs)} | ${s.tokens.input} / ${s.tokens.output} | ${s.costUsd === null ? "-" : `$${s.costUsd.toFixed(3)}`} |`,
    "",
    failing.length ? `Failing tasks (${failing.length}): ${failing.map((t) => `\`${t.id}\` (${t.why})`).join("; ")}.` : "Every task passed.",
    "",
    "A task passes when its step landed, changed the selected element, is not marked by the check pass, and touched no other file.",
    "",
    "| # | Task | Set | Kind | Verdict | Landed | On target | Check | On-system | Contrast | Outside scope | Time | Tokens | Why |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.tasks.map(row),
    "",
  ].join("\n");
}

export interface Comparison {
  better: string[];
  worse: string[];
  added: string[];
  removed: string[];
  scoreDelta: number;
  lines: string[];
}

/** What got better or worse against a baseline report: per task (pass ↔ fail) and the headline numbers. */
export function compare(baseline: EvalReport, current: EvalReport): Comparison {
  const before = new Map(baseline.tasks.map((t) => [t.id, t]));
  const after = new Map(current.tasks.map((t) => [t.id, t]));
  const better: string[] = [];
  const worse: string[] = [];
  const lines: string[] = [];
  for (const t of current.tasks) {
    const b = before.get(t.id);
    if (!b || b.pass === t.pass) continue;
    if (t.pass) {
      better.push(t.id);
      lines.push(`better: ${t.id} now passes (was: ${b.why ?? "fail"})`);
    } else {
      worse.push(t.id);
      lines.push(`worse: ${t.id} now fails: ${t.why ?? "fail"}`);
    }
  }
  const added = current.tasks.filter((t) => !before.has(t.id)).map((t) => t.id);
  const removed = baseline.tasks.filter((t) => !after.has(t.id)).map((t) => t.id);
  if (added.length) lines.push(`new tasks: ${added.join(", ")}`);
  if (removed.length) lines.push(`tasks no longer run: ${removed.join(", ")}`);
  const b = baseline.summary;
  const c = current.summary;
  const delta = (name: string, x: number, y: number, fmt: (v: number) => string = pct) => {
    if (x !== y) lines.push(`${y > x ? "up" : "down"}: ${name} ${fmt(x)} → ${fmt(y)}`);
  };
  delta("score", b.score, c.score);
  delta("on-system rate", b.onSystemRate, c.onSystemRate);
  delta("summed on-system share", b.onSystem.share ?? 0, c.onSystem.share ?? 0);
  delta("contrast findings", b.contrastFindings, c.contrastFindings, String);
  delta("tasks touching other files", b.outsideScope, c.outsideScope, String);
  if (!lines.length) lines.push(`same as the baseline (${b.agent}, ${pct(b.score)})`);
  return { better, worse, added, removed, scoreDelta: round3(c.score - b.score), lines };
}
