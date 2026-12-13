/**
 * The runs in the new editor (#610; master doc › Canvas screens › V3-09 Runs, RN-1 to RN-3): a small zustand store of
 * run cards the host feeds, and the pure reads the run stack draws from. The host owns the queue and the calls
 * (`packages/ui/src/editor2/hostRuns.ts`); the editor only draws the cards and asks through {@link RunsCommands}.
 *
 * A card shows only what an event carried: no step, file or cost until the engine sends them (#443, #444). Copy never
 * uses git words (Decisions 29 Nov, No git words).
 */
import type { StepCheck } from "@inspa/protocol";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Approval } from "./approval.js";
import type { RunWait } from "./waiting.js";

/** The run states of `@inspa/protocol` (RunStateSchema); "needs you" is a flag on a live card, not a state. */
export type RunState = "queued" | "waiting" | "running" | "landing" | "landed" | "conflict" | "failed" | "stopped";

export interface Run {
  id: string;
  /** The prompt, drawn as the card's one-line title. */
  prompt: string;
  state: RunState;
  /** Who sent it (a person id) and their name. */
  by: string;
  byName?: string;
  agent?: string;
  file?: string;
  /** Where the element it was sent on is written (the selection's `data-inspa-src`): what RN-9's wash lands on. */
  src?: string;
  /** The app route the prompt was made on: a run with no element on it edits the screen at this route (the rainbow ring). */
  route?: string;
  /** "screen" when the prompt was on a whole screen (no element), else on an element: what the rainbow ring goes round. */
  scope?: "element" | "screen";
  /** "step 2 of 3", only when the engine says. */
  step?: number;
  parts?: number;
  /** The cost in dollars, only when the engine says. */
  cost?: number;
  /** The last thing the agent said it was doing (a progress line). */
  activity?: string;
  /** A failed run's error (RN-10's "See error"). */
  error?: string;
  /** A failed run's one-line fix when its agent couldn't run (sign in, install, pick another model). */
  hint?: string;
  /** The files a failed run had changed before it stopped (the edit's `error.files`): what Undo the step puts back. */
  left?: string[];
  /**
   * RN-10: the server held this failed step back (`error.failure`, #443): its files are already as they were, and the
   * server's failure card takes one pick. Undo the step drops the held step; Retry goes from the last good step.
   */
  held?: boolean;
  /**
   * The agent already tried one fix itself before this failure showed (`@inspa/protocol` `RunFailure.triedFix`). A
   * draft file's run does that on its first failure (E11 RN-10 and E04 FR-8, Simple; Decisions › Reliability).
   */
  triedFix?: boolean;
  /** What waits on the designer: today only an approval held by the house rules (RN-5, the edit's `done.needsApproval`). */
  needs?: Approval;
  /** Why the last answer to what it needs didn't go through ("Another run is going"). */
  needsError?: string;
  /**
   * SR-3 / SR-6 (#1386): the prompt's screen has no page of its own yet (a placeholder, or a links-only router), so
   * nothing was changed. Its card offers Make it a page ({@link RunsCommands.makePage}); `busy` while that is asked.
   */
  noPage?: { name: string; route: string; busy?: boolean };
  /**
   * CM-9 (E10): a step of the run changes behaviour (logic, data, routing), from the edit's `done.behaviourChange`.
   * Flagged "Behaviour change" on its card in every mode: held in Ask and Visual only, landed flagged in Auto, and
   * still flagged once allowed.
   */
  behaviour?: boolean;
  /** RN-6: what the agent asked (`ask_designer`); the run waits, it never guesses past the question. */
  question?: {
    id: string;
    text: string;
    quickAnswers?: string[];
    target?: string;
  };
  /** RN-3: queued behind another run's lease, what it waits for (`RunWaitSchema`); absent when nothing said. */
  waitingOn?: RunWait;
  /** RN-7: two changes clashed on one element, both versions side by side. */
  merge?: {
    element: string;
    ours: { who: string; source: string };
    theirs: { who: string; source: string };
  };
  /** The agent's steps as they streamed (progress lines, newest last) and the files it changed: the run's Activity feed. */
  log?: string[];
  changed?: string[];
  /** The saved project context the run was told about (names from inspa/context/): "Used context" on its card. */
  context?: string[];
  /** The leash the run was sent with, in words ("Visual only"). */
  leash?: string;
  /** The History step this run landed as (its `n`), read from the session when it landed: what Undo reverts. */
  stepN?: number;
  /** The check pass the step landed with (RN-11) and its on-system score (RN-12), only when the engine ran it (#444). */
  check?: StepCheck;
  /** Plan first (#736): the plan the agent proposed, waiting for Run plan; nothing is edited until then. */
  plan?: RunPlan;
  /**
   * An open run's plan (#1134; the edit's `plan` event, #1133): the prompt was sent with nothing selected, and the agent
   * says first which screens (`*`: every one) and files it will change. Its card shows it as the first step, and the
   * screens it names wear the run's aura.
   */
  planned?: OpenRunPlan;
  /** RN-8: the options a ×3 run made, waiting for a pick. */
  options?: RunOptions;
  /** When it was sent and when it ended (ms). */
  at: number;
  endedAt?: number;
}

/** The agent's plan for a prompt: steps to edit, what it would touch, and what it wants to know first. */
export interface RunPlan {
  steps: string[];
  files: string[];
  components: string[];
  tokens: string[];
  questions: string[];
}

/** An open run's plan: the screens it will change (routes, `*` for every screen) and one line per file. */
export interface OpenRunPlan {
  screens: string[];
  items: Array<{ file: string; screen?: string; why?: string }>;
}

/** What the designer approved: edited steps and the answers given. */
export interface ApprovedRunPlan {
  steps: string[];
  answers?: Array<{ question: string; answer: string }>;
}

/** RN-8 Mix sections: one part of an option's change, which Mix can take or leave. */
export interface RunOptionSection {
  /** The combine request's key for it (`<file>#<index>`, `<file>#all` for a whole file). */
  key: string;
  file: string;
  /** One line: what it changes. */
  label: string;
  /** The lines it changes in the file as it is now; absent for a whole-file change. */
  start?: number;
  end?: number;
}

/** RN-8 one option of a ×3 run: its letter, and the frame beside the original that shows it. */
export interface RunOption {
  id: string;
  letter: string;
  frameId: string;
  /**
   * OP-3: an open run's option shows on every screen it changed, one frame each; `frameId` is the first of them. Absent
   * for an option of one screen.
   */
  frameIds?: string[];
  headline?: string;
  /** Off-system values it added (RN-13), when the server checked. */
  findings?: number;
  files?: number;
  failed?: string;
  /** RN-8 Mix sections: the parts of its change, when the host knows them. */
  sections?: RunOptionSection[];
  /** RN-13: what the check pass measured for it; a number the engine couldn't measure is absent. */
  metrics?: {
    onSystem?: number;
    contrastIssues?: number;
    a11yFindings?: number;
    bundleDeltaBytes?: number;
  };
}

export interface RunOptions {
  items: RunOption[];
  /** RN-13: what the options are judged on ("scannability"), shown on every option. */
  criteria?: string[];
  /** The id picked, once the vote is done. */
  picked?: string;
  /** V3-08 Esc / Keep all: none picked, every finished option kept as an explore draft. The run is settled. */
  kept?: boolean;
  /** Why a pick didn't go through. */
  error?: string;
  busy?: boolean;
}

/** Who sent a run when presence names nobody (solo): this tab's person. */
export const SOLO = "you";

/** Everyone or only my runs (RN-2). */
export type RunsFilter = "everyone" | "mine";

/** What the tray's buttons ask the host to do. A command the host leaves out is drawn disabled. */
export interface RunsCommands {
  stop?: (ids: readonly string[]) => void;
  /** RN-3: a run waiting on another run's lease works in its own lane now. Absent: the Waiting card has no button. */
  runInLane?: (id: string) => void;
  cancel?: (id: string) => void;
  resume?: (id: string) => void;
  retry?: (id: string) => void;
  undo?: (id: string) => void;
  /** RN-10 Fix it: a new run on the same element with the failed run's error attached. */
  fix?: (id: string) => void;
  /** SR-3 / SR-6 Make it a page: run `id`'s screen ({@link Run.noPage}) gets a page of its own at its route. */
  makePage?: (id: string) => void;
  /** RN-6: answer run `id`'s question. */
  answer?: (id: string, questionId: string, answer: string) => void;
  /** RN-7: pick on run `id`'s clash card. */
  resolve?: (id: string, choice: "keep-ours" | "keep-theirs" | "combine" | "send-back") => void;
  /** Plan first: run the approved plan of run `id`. */
  runPlan?: (id: string, plan: ApprovedRunPlan) => void;
  /**
   * RN-8 Combine: one more option made from options `optionIds` of run `id`. `sections` names, per option, the section
   * keys to take when some were left out; an option it doesn't name goes whole.
   */
  combine?: (id: string, optionIds: readonly string[], sections?: Readonly<Record<string, readonly string[]>>) => void;
  /** V3-08 Esc while deciding: keep every option of run `id` as an explore draft; the run settles ({@link keepOptions}). */
  keep?: (id: string) => void;
  /** RN-8: pick option `optionId` of run `id`; the others stay as rejected drafts. */
  pick?: (id: string, optionId: string, reason?: string) => void;
  /** RN-5: land the held step (`/api/runs/approve`) or drop it (`/api/runs/reject`). */
  approve?: (id: string) => void;
  skip?: (id: string) => void;
  /** RN-3 Follow up: a new run on what landed run `id` changed, with `prompt` ("tighter"). */
  followUp?: (id: string, prompt: string) => void;
  /** Open run `id` somewhere of the host's own; left out, the editor's run inspector opens on it (RN-3, C05). */
  open?: (id: string) => void;
  /**
   * Whether the host can send run `id` again (Fix it, Retry, Resume). False for runs it never sent, such as the
   * composer's refusals (×3, no target) and steps held before this tab opened: their cards hide those buttons. Left out,
   * every run counts as one it can send again.
   */
  canRetry?: (id: string) => boolean;
}

/** Whether Fix it, Retry and Resume belong on run `id`'s card: the host has the command and can send the run again. */
export function canResend(commands: RunsCommands, id: string): boolean {
  return commands.canRetry ? commands.canRetry(id) : true;
}

export interface RunsData {
  /** Newest last; queued runs keep their queue order among themselves. */
  runs: Run[];
  paused: boolean;
  filter: RunsFilter;
  /** The stack is expanded (⌘J, or the summary line opened): every line, and the controls row with Landed today. */
  expanded: boolean;
  /** The run the run inspector is open on (RN-3 click, C05), or null when it is closed. */
  inspecting: string | null;
  /** The last thing said to screen readers (SY-2), with a counter so the same words are said again. */
  said: { text: string; n: number };
}

export interface RunsState extends RunsData {
  add(run: Run): void;
  patch(id: string, patch: Partial<Run>): void;
  remove(id: string): void;
  /** RN-3 Edit: a queued run's prompt, before it starts. Only queued runs change; an empty prompt is ignored. */
  rename(id: string, prompt: string): void;
  /** Move queued run `id` to where queued run `before` is (drag to reorder). */
  reorder(id: string, before: string): void;
  setPaused(paused: boolean): void;
  setFilter(filter: RunsFilter): void;
  setExpanded(expanded: boolean): void;
  /** Open the run inspector on run `id`, or close it (null). */
  inspect(id: string | null): void;
  say(text: string): void;
}

export type RunsStore = StoreApi<RunsState>;

export const RUNS_EMPTY: RunsData = {
  runs: [],
  paused: false,
  filter: "everyone",
  expanded: false,
  inspecting: null,
  said: { text: "", n: 0 },
};

export function createRunsStore(init: Partial<RunsData> = {}): RunsStore {
  return createStore<RunsState>()((set) => ({
    ...RUNS_EMPTY,
    ...init,
    add: (run) => set((s) => ({ runs: [...s.runs, run] })),
    patch: (id, patch) =>
      set((s) => ({
        runs: s.runs.map((r) => (r.id === id ? { ...r, ...patch } : r)),
      })),
    // A run that goes takes the run inspector open on it with it.
    remove: (id) =>
      set((s) => ({
        runs: s.runs.filter((r) => r.id !== id),
        inspecting: s.inspecting === id ? null : s.inspecting,
      })),
    rename: (id, prompt) =>
      set((s) => {
        const text = prompt.trim();
        if (!text || !s.runs.some((r) => r.id === id && r.state === "queued")) return s;
        return { runs: s.runs.map((r) => (r.id === id ? { ...r, prompt: text } : r)) };
      }),
    reorder: (id, before) =>
      set((s) => {
        if (id === before) return s;
        const moving = s.runs.find((r) => r.id === id);
        if (!moving || moving.state !== "queued") return s;
        const rest = s.runs.filter((r) => r.id !== id);
        const at = rest.findIndex((r) => r.id === before);
        if (at < 0) return s;
        // Dropping on a card below puts it after that card; on one above, before it.
        const from = s.runs.findIndex((r) => r.id === id);
        const to = s.runs.findIndex((r) => r.id === before);
        rest.splice(from < to ? at + 1 : at, 0, moving);
        return { runs: rest };
      }),
    setPaused: (paused) => set({ paused }),
    setFilter: (filter) => set({ filter }),
    setExpanded: (expanded) => set({ expanded }),
    inspect: (inspecting) => set({ inspecting }),
    say: (text) => set((s) => ({ said: { text, n: s.said.n + 1 } })),
  }));
}

const LIVE: readonly RunState[] = ["waiting", "running", "landing", "conflict"];

export function isLive(r: Run): boolean {
  return LIVE.includes(r.state);
}

/**
 * RN-8 / V3-08: how an options run was decided: an option picked, every option kept, or not yet (null). The one read the
 * run line, the decide strip and History share (#1732), so none of them keeps a copy of its own.
 */
export function optionsDecided(r: Pick<Run, "options">): "picked" | "kept" | null {
  if (!r.options) return null;
  if (r.options.picked) return "picked";
  return r.options.kept ? "kept" : null;
}

/** The options a Keep all keeps: every one that finished (as the decide strip's toast counts them). */
export function keptCount(r: Pick<Run, "options">): number {
  return r.options?.items.filter((i) => !i.failed).length ?? 0;
}

/**
 * V3-08 Esc / Keep all (#1732): the transition that settles an options run with none picked. Nothing changed in the
 * files, so the run ends Stopped underneath (no landed wash, no hot-reload hold, no step to see) while its line reads
 * "Kept 3 options" with the landed mark and leaves on the usual 4 s; History reads it as kept, not Working.
 */
export function keepOptions(r: Run, now: number = Date.now()): Partial<Run> {
  if (!r.options || optionsDecided(r)) return {};
  return { state: "stopped", endedAt: now, activity: undefined, options: { ...r.options, kept: true, busy: false, error: undefined } };
}

export function needsYou(r: Run): boolean {
  return !!r.needs || r.state === "conflict" || (!!r.options && !optionsDecided(r)) || !!r.plan || !!r.question;
}

/** V3-09 RN-1: the stack shows three lines; more fold into one summary line. */
export const MAX_LINES = 3;

/** A line's status (the DOM's `data-status`): needs you, failed, running, queued, landed or stopped. */
export type LineStatus = "need" | "failed" | "running" | "queued" | "landed" | "stopped";

export function lineStatus(r: Run): LineStatus {
  if (needsYou(r)) return "need";
  if (r.state === "failed") return "failed";
  if (r.state === "queued") return "queued";
  // A Keep all settled the run: it reads as done, like a landing, though nothing was written.
  if (r.state === "landed" || optionsDecided(r) === "kept") return "landed";
  if (r.state === "stopped") return "stopped";
  return "running";
}

/**
 * The word a line's name starts with (V3-09 Keys and accessibility): "Needs you", "Working, step 2 of 3", "Queued",
 * "Landed". A draft file's says "Working…" with no step (SY-3).
 */
export function lineWord(r: Run, simple = false): string {
  switch (lineStatus(r)) {
    case "need":
      return "Needs you";
    case "failed":
      return "Didn't land";
    case "queued":
      return "Queued";
    case "landed":
      if (optionsDecided(r) === "kept") return `Kept ${keptCount(r)} ${keptCount(r) === 1 ? "option" : "options"}`;
      return "Landed";
    case "stopped":
      return "Stopped";
    case "running":
      if (simple) return "Working…";
      if (r.state === "waiting") return "Waiting";
      // RN-3 Landing: the step is written and goes in with the hot reload while it is checked.
      if (r.state === "landing") return "Landing";
      return r.step && r.parts ? `Working, step ${r.step} of ${r.parts}` : "Working";
  }
}

/** RN-3 step segments: done, active, pending; none on a draft file or when the engine sent no count (SY-3). */
export function segments(r: Run, simple = false): Array<"done" | "active" | "pending"> {
  if (simple || !r.step || !r.parts) return [];
  const ended = r.state === "landed";
  return Array.from({ length: r.parts }, (_, i) => (ended || i < r.step! - 1 ? "done" : i === r.step! - 1 ? "active" : "pending"));
}

export interface StackCounts {
  total: number;
  needs: number;
  failed: number;
  working: number;
  queued: number;
  landed: number;
}

export interface Stack {
  /** Every line, top to bottom: needs you (and failures), landed or stopped for their 4 s, running newest first, queued. */
  all: Run[];
  /** Over {@link MAX_LINES} lines the stack shows one summary line until it is expanded (MO-RN-8). */
  folded: boolean;
  counts: StackCounts;
}

/**
 * The run stack (V3-09 RN-1, MO-RN-5, MO-RN-11): the lines in their fixed order. `showing` holds the ended (landed or
 * stopped) runs whose 4 s are not over (./landed.ts); any other ended run is in Landed today, not the stack.
 */
export function stackOf(runs: readonly Run[], showing: ReadonlySet<string>, filter: RunsFilter = "everyone", you: string | null = null): Stack {
  const shown = filter === "mine" ? runs.filter((r) => r.by === you) : runs;
  const need: Run[] = [];
  const failed: Run[] = [];
  const ended: Run[] = [];
  const running: Run[] = [];
  const queued: Run[] = [];
  for (const r of shown) {
    const st = lineStatus(r);
    if (st === "need") need.push(r);
    else if (st === "failed") failed.push(r);
    else if (st === "queued") queued.push(r);
    else if (st === "running") running.push(r);
    else if (showing.has(r.id)) ended.push(r);
  }
  const newest = (a: Run, b: Run) => b.at - a.at;
  ended.sort((a, b) => (b.endedAt ?? b.at) - (a.endedAt ?? a.at));
  running.sort(newest);
  const all = [...need, ...failed, ...ended, ...running, ...queued];
  return {
    all,
    folded: all.length > MAX_LINES,
    counts: { total: all.length, needs: need.length, failed: failed.length, working: running.length, queued: queued.length, landed: ended.length },
  };
}

/** The summary line's words (V3-09 C): "5 runs · 1 needs you · 3 working · 1 queued". */
export function summaryText(c: StackCounts): string {
  const parts = [`${c.total} runs`];
  if (c.needs) parts.push(`${c.needs} needs you`);
  if (c.failed) parts.push(`${c.failed} failed`);
  if (c.working) parts.push(`${c.working} working`);
  if (c.queued) parts.push(`${c.queued} queued`);
  if (c.landed) parts.push(`${c.landed} landed`);
  return parts.join(" · ");
}

export interface RunGroups {
  needs: Run[];
  running: Run[];
  queued: Run[];
  /** Failed today, newest first: their own group, never under Landed. */
  failed: Run[];
  /** Landed and stopped today, newest first. */
  ended: Run[];
}

function sameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

/** The tray's groups (RN-2) for the filter: Needs you, Running, Queued (queue order), and today's ended runs. */
export function runGroups(runs: readonly Run[], filter: RunsFilter, you: string | null, now: number): RunGroups {
  const shown = filter === "mine" ? runs.filter((r) => r.by === you) : runs;
  const g: RunGroups = { needs: [], running: [], queued: [], failed: [], ended: [] };
  for (const r of shown) {
    if (needsYou(r)) g.needs.push(r);
    else if (isLive(r)) g.running.push(r);
    else if (r.state === "queued") g.queued.push(r);
    else if (sameDay(r.endedAt ?? r.at, now)) (r.state === "failed" ? g.failed : g.ended).push(r);
  }
  g.ended.reverse();
  g.failed.reverse();
  return g;
}

/** The muted line under a card's title: who, agent, file, step; only what is known. A draft file's: who and agent (SY-3). */
export function runMeta(r: Run, you: string | null, simple = false): string {
  const who = r.by === you ? "You" : (r.byName ?? "");
  const step = !simple && r.step && r.parts ? `step ${r.step} of ${r.parts}` : "";
  const parts = [who, r.agent, simple ? "" : r.file, step].filter(Boolean);
  if (!parts.length && r.activity) return r.activity;
  return parts.join(" · ");
}

/** A draft file's tray (SY-3, E11 RN-2 Simple): one list, newest first, of what the grouped tray would show. */
export function simpleList(runs: readonly Run[], filter: RunsFilter, you: string | null, now: number): Run[] {
  const g = runGroups(runs, filter, you, now);
  return [...g.needs, ...g.running, ...g.queued, ...g.failed, ...g.ended].sort((a, b) => b.at - a.at);
}

/** "$0.04", or null when the engine sent no cost. */
export function runCost(r: Run): string | null {
  return typeof r.cost === "number" ? `$${r.cost.toFixed(2)}` : null;
}

/** Each state's word on its card (RN-3); no git words. */
export const STATE_WORD: Record<RunState, string> = {
  queued: "Queued",
  waiting: "Waiting",
  running: "Running",
  landing: "Landing",
  landed: "Landed",
  conflict: "Two changes clashed",
  failed: "Failed",
  stopped: "Stopped",
};
