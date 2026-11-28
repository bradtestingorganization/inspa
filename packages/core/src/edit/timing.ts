/**
 * Where an edit's time went (#1372). Pure and browser-safe (the UI imports it as
 * `@inspa/core/timing`): no Node imports here.
 *
 * `runEdit` stamps the agent's side (agent started, first tool call, first write, agent
 * finished) on its `done` event; the CLI adds when the request was queued, when Inspa
 * finished recording the step and when the app's hot reload was seen, and stores the
 * whole thing on the session step (`Checkpoint.timing`).
 *
 * Every `…Ms` field is milliseconds after `queuedAt`.
 */

/**
 * How an edit ran: `direct` (Inspa wrote the change itself, no agent), `scoped` (#1370: the
 * agent limited to the named files and to read/edit tools) or `open` (the agent may search and
 * write anywhere in the project).
 */
export type EditMode = "direct" | "scoped" | "open";

export interface EditTiming {
  /** ISO time the edit was queued (the request reached Inspa). */
  queuedAt: string;
  mode: EditMode;
  /** The model the agent ran on, when known (`default` = the provider's default). Absent for `direct`. */
  model?: string;
  /** Inspa handed the task to the agent. */
  agentStartedMs?: number;
  /** The agent's first tool call (a read, a search or a write). */
  firstToolMs?: number;
  /** The first file write (the agent's, or Inspa's own for a `direct` edit). */
  firstWriteMs?: number;
  /** The agent returned its result. */
  agentFinishedMs?: number;
  /** Inspa finished its own work: the step is recorded. */
  doneMs?: number;
  /** The app's hot reload was seen after the first write. Absent when none was reported. */
  reloadMs?: number;
  /** Scoped mode (#1370): the scoped run could not finish and the edit ran again as an open task. */
  widened?: boolean;
  /** Warm agent (#1371): the edit ran on the agent kept warm for the design session. */
  warm?: boolean;
  /** Start, broken down (#1701): the agent took the request (its process is up and signed in). */
  agentReadyMs?: number;
  /** Start, broken down (#1701): the model's first output arrived. */
  firstOutputMs?: number;
  /** Start, broken down (#1701): what the agent told about the start of the run. Absent for an agent that tells nothing. */
  start?: StartDetail;
  /**
   * Parallel multi-select (#1367): the change ran as one agent call per source file, at the same
   * time. Each call's own stamps; the fields above are the earliest start, tool call and write and
   * the latest finish of all of them.
   */
  groups?: GroupTiming[];
}

/**
 * What an agent told about the start of a run (#1701), from its `AgentMark`s. Every number is the
 * provider's own, as reported; a field it did not report is absent (never a made-up 0).
 */
export interface StartDetail {
  /** Length of the prompt Inspa handed the agent, in characters. */
  promptChars?: number;
  /** Files the prompt named for a scoped run. */
  files?: number;
  /** Reference images attached. */
  images?: number;
  /** The agent's own session id, shortened. Two edits with the same one ran on one kept-alive agent. */
  session?: string;
  /** The number of this edit in that session: 1 on a new session. */
  turn?: number;
  /** Tokens the first model call was sent, prompt-cache reads and writes included. */
  contextTokens?: number;
  /** How many of them the provider read from its prompt cache. */
  cacheReadTokens?: number;
  /** The agent's own measure: from taking the request to sending the first model request. */
  requestMs?: number;
  /** The agent's own measure: time to the first token. */
  ttftMs?: number;
  /** The agent's own measure: time spent in model calls over the whole run. */
  apiMs?: number;
  /** Model turns of the whole run. */
  turns?: number;
}

/** One call of a parallel multi-select (#1367). `…Ms` are milliseconds after `queuedAt`, like the rest. */
export interface GroupTiming {
  /** The call's source file, root-relative. */
  file: string;
  /** How many of the selected elements the call covered. */
  elements: number;
  startedMs: number;
  finishedMs: number;
  /** False when the call failed (its changes were put back). */
  ok: boolean;
}

/** How long one call of a parallel multi-select ran. */
export function groupMs(g: GroupTiming): number {
  return Math.max(0, g.finishedMs - g.startedMs);
}

/**
 * What running the calls at once saved (#1367): the sum of every call's own time minus the time
 * from the first start to the last finish. 0 for fewer than two calls.
 */
export function parallelSavedMs(groups: readonly GroupTiming[] | undefined): number {
  if (!groups || groups.length < 2) return 0;
  const sum = groups.reduce((n, g) => n + groupMs(g), 0);
  const span = Math.max(...groups.map((g) => g.finishedMs)) - Math.min(...groups.map((g) => g.startedMs));
  return Math.max(0, sum - span);
}

export const TIMING_PART_KEYS = ["start", "reading", "writing", "reload"] as const;
export type TimingPartKey = (typeof TIMING_PART_KEYS)[number];

export interface TimingPart {
  key: TimingPartKey;
  /** The label the UI and the table show. */
  label: string;
  ms: number;
}

const LABELS: Record<TimingPartKey, string> = { start: "Start", reading: "Reading", writing: "Writing", reload: "Reload" };

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

/** When the change was complete for the designer: the latest of agent finished, step recorded and reload seen. */
export function timingTotalMs(t: EditTiming): number {
  return Math.max(num(t.agentFinishedMs) ?? 0, num(t.doneMs) ?? 0, num(t.reloadMs) ?? 0);
}

/**
 * The four parts of an edit, in order; they add up to `timingTotalMs`:
 *  - **Start**: queued → the first tool call (Inspa's setup, the agent starting, the model's first answer).
 *  - **Reading**: the first tool call → the first write.
 *  - **Writing**: the first write → the agent finished.
 *  - **Reload**: the agent finished → the change recorded and on screen (0 when it already was).
 * A stamp that is missing collapses its part to 0 (a `direct` edit has no reading; an edit that
 * wrote nothing has no writing).
 */
export function timingParts(t: EditTiming): TimingPart[] {
  const total = timingTotalMs(t);
  const finished = Math.min(total, num(t.agentFinishedMs) ?? num(t.doneMs) ?? total);
  const write = Math.min(finished, num(t.firstWriteMs) ?? finished);
  const tool = Math.min(write, num(t.firstToolMs) ?? write);
  const ms: Record<TimingPartKey, number> = { start: tool, reading: write - tool, writing: finished - write, reload: total - finished };
  return TIMING_PART_KEYS.map((key) => ({ key, label: LABELS[key], ms: ms[key] }));
}

export const START_PART_KEYS = ["setup", "agent", "answer", "tool"] as const;
export type StartPartKey = (typeof START_PART_KEYS)[number];

export interface StartPart {
  key: StartPartKey;
  label: string;
  /** Undefined when one of the two stamps the part lies between is missing. */
  ms: number | undefined;
  /** On the last part: the agent made no tool call, so the part runs to the end of Start (the agent finishing) instead. */
  noTool?: boolean;
}

const START_LABELS: Record<StartPartKey, string> = { setup: "Setup", agent: "Agent start", answer: "First answer", tool: "To tool" };

/**
 * Start, broken down (#1701). The four sub-parts lie between five stamps and add up to the Start part
 * when every stamp is there:
 *  - **Setup**: queued → Inspa handed the task to the agent (the request, the undo point, the context).
 *  - **Agent start**: → the agent took the request (on a cold run a new process starting and signing in; on an
 *    agent kept warm, the wait for it if it is still starting).
 *  - **First answer**: → the model's first output (the agent building its context, the request, the model).
 *  - **To tool**: → the first tool call (the model writing before it acts; 0 when its first output is the call).
 *    An agent that made no tool call has no such moment: Start then runs to the agent finishing (see
 *    `timingParts`), and so does this part, marked `noTool`, so the four still add up to Start.
 * A part with a missing stamp is undefined, never guessed. Undefined as a whole for an edit whose agent
 * sent no marks (a `direct` edit, a step recorded before #1701, an adapter without them).
 */
export function startParts(t: EditTiming): StartPart[] | undefined {
  if (num(t.agentReadyMs) === undefined && num(t.firstOutputMs) === undefined) return undefined;
  const end = timingParts(t)[0]!.ms;
  const within = (v: number | undefined, from: number) => (v === undefined ? undefined : Math.min(end, Math.max(from, v)));
  const started = within(num(t.agentStartedMs), 0);
  const ready = within(num(t.agentReadyMs), started ?? 0);
  const output = within(num(t.firstOutputMs), ready ?? started ?? 0);
  const noTool = num(t.firstToolMs) === undefined;
  const between = (a: number | undefined, b: number | undefined) => (a === undefined || b === undefined ? undefined : Math.max(0, b - a));
  const ms: Record<StartPartKey, number | undefined> = {
    setup: started,
    agent: between(started, ready),
    answer: between(ready, output),
    tool: between(output, end),
  };
  return START_PART_KEYS.map((key) => ({ key, label: START_LABELS[key], ms: ms[key], ...(key === "tool" && noTool && ms.tool !== undefined ? { noTool: true } : {}) }));
}

/**
 * What Inspa itself added around the agent: everything from queued to the step being
 * recorded, minus the agent's own run. For a `direct` edit that is the whole edit.
 * The hot reload (the app's dev server) is not counted. Undefined until `doneMs` is known.
 */
export function inspaOverheadMs(t: EditTiming): number | undefined {
  const done = num(t.doneMs);
  if (done === undefined) return undefined;
  const started = num(t.agentStartedMs);
  const finished = num(t.agentFinishedMs);
  const agent = started !== undefined && finished !== undefined ? Math.max(0, finished - started) : 0;
  return Math.max(0, done - agent);
}

/** `18.4 s` (one decimal; under a tenth of a second, whole milliseconds: `40 ms`). */
export function formatSeconds(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  return ms < 100 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

const MODE_LABELS: Record<EditMode, string> = { direct: "Direct", scoped: "Scoped", open: "Open" };

/** `Scoped`, `Open (needed a wider search)`, `Direct`; `, warm agent` when the warm agent ran it. */
export function modeLabel(t: Pick<EditTiming, "mode" | "widened" | "warm">): string {
  const base = MODE_LABELS[t.mode] ?? String(t.mode);
  return `${base}${t.widened ? " (needed a wider search)" : ""}${t.warm ? ", warm agent" : ""}`;
}

/** Keep a well-formed timing from untrusted JSON (a session file, an API answer); otherwise undefined. */
export function parseEditTiming(v: unknown): EditTiming | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r.queuedAt !== "string" || (r.mode !== "direct" && r.mode !== "scoped" && r.mode !== "open")) return undefined;
  const out: EditTiming = { queuedAt: r.queuedAt, mode: r.mode };
  if (typeof r.model === "string" && r.model) out.model = r.model;
  for (const k of ["agentStartedMs", "firstToolMs", "firstWriteMs", "agentFinishedMs", "doneMs", "reloadMs"] as const) {
    const n = num(r[k]);
    if (n !== undefined) out[k] = n;
  }
  if (r.widened === true) out.widened = true;
  if (r.warm === true) out.warm = true;
  for (const k of ["agentReadyMs", "firstOutputMs"] as const) {
    const n = num(r[k]);
    if (n !== undefined) out[k] = n;
  }
  const start = parseStartDetail(r.start);
  if (start) out.start = start;
  if (Array.isArray(r.groups)) {
    const groups: GroupTiming[] = [];
    for (const raw of r.groups.slice(0, 64) as unknown[]) {
      const g = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const startedMs = num(g.startedMs);
      const finishedMs = num(g.finishedMs);
      if (typeof g.file !== "string" || !g.file || startedMs === undefined || finishedMs === undefined) continue;
      groups.push({ file: g.file, elements: num(g.elements) ?? 1, startedMs, finishedMs, ok: g.ok !== false });
    }
    if (groups.length) out.groups = groups;
  }
  return out;
}

const START_DETAIL_NUMBERS = ["promptChars", "files", "images", "turn", "contextTokens", "cacheReadTokens", "requestMs", "ttftMs", "apiMs", "turns"] as const;

/** Keep a well-formed start detail from untrusted JSON; undefined when nothing in it is usable. */
export function parseStartDetail(v: unknown): StartDetail | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  const out: StartDetail = {};
  for (const k of START_DETAIL_NUMBERS) {
    const n = num(r[k]);
    if (n !== undefined) out[k] = n;
  }
  if (typeof r.session === "string" && /^[A-Za-z0-9]{1,16}$/.test(r.session)) out.session = r.session;
  return Object.keys(out).length ? out : undefined;
}

/** One row of the timings table: an edit and what it was. */
export interface TimingRow {
  timing: EditTiming;
  /** What the change was (the prompt, or the step's summary), one line. */
  title?: string;
  /** The agent ran and changed no file (#1701): there is no step, so the row comes from the session's own note of it. */
  unchanged?: boolean;
}

/** Sum of each part over several timings (a session, or the changes of one selection group). */
export function sumTimings(timings: readonly EditTiming[]): { count: number; totalMs: number; parts: TimingPart[] } {
  const ms: Record<TimingPartKey, number> = { start: 0, reading: 0, writing: 0, reload: 0 };
  let totalMs = 0;
  for (const t of timings) {
    totalMs += timingTotalMs(t);
    for (const p of timingParts(t)) ms[p.key] += p.ms;
  }
  return { count: timings.length, totalMs, parts: TIMING_PART_KEYS.map((key) => ({ key, label: LABELS[key], ms: ms[key] })) };
}

/**
 * The table `inspa doctor --timings` prints: one row per edit, newest first, with the total,
 * the four parts and Inspa's own overhead. Plain text, columns padded.
 */
export function formatTimingTable(rows: readonly TimingRow[]): string {
  if (!rows.length) return "No timed edits yet. Make an edit in Inspa, then run this again.\n";
  const head = ["When", "Mode", "Model", "Total", "Start", "Reading", "Writing", "Reload", "Inspa", "Change"];
  const body = rows.map(({ timing: t, title, unchanged }) => {
    const parts = timingParts(t);
    const overhead = inspaOverheadMs(t);
    const when = t.queuedAt.replace("T", " ").replace(/\.\d+Z$/, "Z");
    const mode = `${t.mode}${t.widened ? "+wider" : ""}${t.warm ? " warm" : ""}`;
    return [
      when,
      mode,
      t.model ?? "-",
      formatSeconds(timingTotalMs(t)),
      ...parts.map((p) => `${formatSeconds(p.ms)}${p.key === "reload" && t.reloadMs === undefined ? "*" : ""}`),
      overhead === undefined ? "-" : formatSeconds(overhead),
      `${unchanged ? "(no file changed) " : ""}${(title ?? "").replace(/\s+/g, " ").trim().slice(0, 48)}`.trim(),
    ];
  });
  const notes = [
    "Start: queued to the first tool call. Reading: to the first write. Writing: to the agent finishing.",
    "Reload: from the agent finishing to the step recorded and the app reloaded. Inspa: everything but the agent's own run.",
    ...(rows.some((r) => r.timing.reloadMs === undefined)
      ? [
          "* no hot reload was reported for that edit: the time is Inspa recording the step. Only the Inspa Vite plugin's client reports",
          "  a hot reload; an app opened without the plugin (through the proxy), or one that is not on Vite, reports none.",
        ]
      : []),
  ];
  return [...table(head, body), "", ...notes, ...startTable(rows)].join("\n") + "\n";
}

/** Plain-text columns: a header, a rule, the rows; every column but the last padded. */
function table(head: string[], body: string[][]): string[] {
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i]!.length)));
  const line = (cells: string[]) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]!))).join("  ").trimEnd();
  return [line(head), line(widths.map((w) => "-".repeat(w))), ...body.map(line)];
}

const count = (n: number | undefined): string => (n === undefined ? "-" : String(Math.round(n)));

/**
 * The second table of `inspa doctor --timings` (#1701): the Start part of every edit whose agent
 * reported its start, broken down. Empty when no edit has one.
 */
function startTable(rows: readonly TimingRow[]): string[] {
  const body: string[][] = [];
  let anyNoTool = false;
  for (const { timing: t } of rows) {
    const parts = startParts(t);
    if (!parts) continue;
    const d = t.start ?? {};
    const cell = (ms: number | undefined) => (ms === undefined ? "-" : formatSeconds(ms));
    if (parts.some((p) => p.noTool)) anyNoTool = true;
    body.push([
      t.queuedAt.replace("T", " ").replace(/\.\d+Z$/, "Z"),
      formatSeconds(timingParts(t)[0]!.ms),
      ...parts.map((p) => `${cell(p.ms)}${p.noTool ? "+" : ""}`),
      d.session ? `${d.session}${t.warm ? " warm" : ""}` : t.warm ? "warm" : "-",
      count(d.turn),
      count(d.promptChars),
      count(d.contextTokens),
      count(d.cacheReadTokens),
      cell(d.requestMs),
      cell(d.ttftMs),
    ]);
  }
  if (!body.length) return [];
  const head = ["When", "Start", "Setup", "Agent start", "First answer", "To tool", "Session", "Turn", "Prompt", "Context", "Cached", "Request", "TTFT"];
  return [
    "",
    "Start, broken down (edits whose agent reports its start)",
    "",
    ...table(head, body),
    "",
    "Setup: queued to Inspa handing the task to the agent. Agent start: to the agent taking it (on a cold run a new process",
    "starting and signing in; on an agent kept warm, the wait for it if it is still starting). First answer: to the model's",
    "first output. To tool: to the first tool call. The four add up to Start.",
    ...(anyNoTool ? ["+ the agent made no tool call in that edit: Start runs to the agent finishing, and so does the last part."] : []),
    "Session and Turn: the agent's own session and this edit's number in it; the same session with a rising turn is one agent",
    "kept alive, and a new session with turn 1 on every edit is a new agent each time.",
    "Prompt: characters Inspa handed the agent. Context and Cached: tokens the first model call was sent, and how many of them",
    "came from the provider's prompt cache. Request and TTFT: the agent's own measure of the time to its first model request",
    "and to the first token. - means the agent did not report it.",
  ];
}
