/**
 * The runs in the new editor (#610, master doc › Canvas screens › E11 Runs, RN-1 to RN-3): a small zustand store of
 * run cards the host feeds, and the pure reads the pill and the tray draw from. The host owns the queue and the calls
 * (`packages/ui/src/editor2/hostRuns.ts`); the editor only draws the cards and asks through {@link RunsCommands}.
 *
 * A card shows only what an event carried: no step, file or cost until the engine sends them (#443, #444). Copy never
 * uses git words (Decisions 29 Nov, No git words).
 */
import type { StepCheck } from "@inspa/protocol";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Approval } from "./approval.js";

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

/** What the designer approved: edited steps and the answers given. */
export interface ApprovedRunPlan {
  steps: string[];
  answers?: Array<{ question: string; answer: string }>;
}

/** RN-8 one option of a ×3 run: its letter, and the frame beside the original that shows it. */
export interface RunOption {
  id: string;
  letter: string;
  frameId: string;
  headline?: string;
  /** Off-system values it added (RN-13), when the server checked. */
  findings?: number;
  files?: number;
  failed?: string;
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
  cancel?: (id: string) => void;
  resume?: (id: string) => void;
  retry?: (id: string) => void;
  undo?: (id: string) => void;
  /** RN-10 Fix it: a new run on the same element with the failed run's error attached. */
  fix?: (id: string) => void;
  /** RN-6: answer run `id`'s question. */
  answer?: (id: string, questionId: string, answer: string) => void;
  /** RN-7: pick on run `id`'s clash card. */
  resolve?: (id: string, choice: "keep-ours" | "keep-theirs" | "combine" | "send-back") => void;
  /** Plan first: run the approved plan of run `id`. */
  runPlan?: (id: string, plan: ApprovedRunPlan) => void;
  /** RN-8 Combine: one more option made from options `optionIds` of run `id`. */
  combine?: (id: string, optionIds: readonly string[]) => void;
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
  trayOpen: boolean;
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
  setTray(open: boolean): void;
  /** Open the run inspector on run `id`, or close it (null). */
  inspect(id: string | null): void;
  say(text: string): void;
}

export type RunsStore = StoreApi<RunsState>;

export const RUNS_EMPTY: RunsData = {
  runs: [],
  paused: false,
  filter: "everyone",
  trayOpen: false,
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
    setTray: (trayOpen) => set({ trayOpen }),
    inspect: (inspecting) => set({ inspecting }),
    say: (text) => set((s) => ({ said: { text, n: s.said.n + 1 } })),
  }));
}

/** "Landed" leaves the pill 10 s after the landing (RN-1). */
export const LANDED_SHOWN_MS = 10_000;
/** The pill hides when nothing has run for 10 minutes (RN-1). */
export const PILL_IDLE_MS = 10 * 60_000;

const LIVE: readonly RunState[] = ["waiting", "running", "landing", "conflict"];

export function isLive(r: Run): boolean {
  return LIVE.includes(r.state);
}

export function needsYou(r: Run): boolean {
  return !!r.needs || r.state === "conflict" || (!!r.options && !r.options.picked) || !!r.plan || !!r.question;
}

export interface PillCounts {
  running: number;
  needs: number;
  queued: number;
  landed: number;
  failed: number;
  paused: boolean;
}

/** The pill's counts at `now` (RN-1): landings within the last 10 s; failures until the pill goes idle. */
export function pillCounts(data: Pick<RunsData, "runs" | "paused">, now: number): PillCounts {
  const c: PillCounts = {
    running: 0,
    needs: 0,
    queued: 0,
    landed: 0,
    failed: 0,
    paused: data.paused,
  };
  for (const r of data.runs) {
    if (needsYou(r)) c.needs++;
    else if (isLive(r)) c.running++;
    else if (r.state === "queued") c.queued++;
    else if (r.state === "landed" && now - (r.endedAt ?? r.at) < LANDED_SHOWN_MS) c.landed++;
    else if (r.state === "failed" && now - (r.endedAt ?? r.at) < PILL_IDLE_MS) c.failed++;
  }
  return c;
}

/** Whether the pill has anything to say; it hides when it doesn't. */
export function pillShown(c: PillCounts): boolean {
  return c.running + c.needs + c.queued + c.landed + c.failed > 0;
}

/**
 * The pill's words, in order; "needs you" is always last (RN-1). On a draft file (`simple`, SY-3) the pill says
 * "Working…" and "Needs you", with no counts or queue (E11 RN-1, Simple).
 */
export function pillParts(c: PillCounts, simple = false): { key: string; text: string }[] {
  const parts: { key: string; text: string }[] = [];
  if (simple) {
    if (c.running || c.queued) parts.push({ key: "running", text: "Working…" });
    if (c.failed) parts.push({ key: "failed", text: "! Didn't land" });
    if (c.landed && !c.running && !c.queued && !c.needs) parts.push({ key: "landed", text: "✓ Landed" });
    if (c.needs) parts.push({ key: "needs", text: "Needs you" });
    return parts;
  }
  if (c.running) parts.push({ key: "running", text: `${c.running} running` });
  if (c.queued)
    parts.push({
      key: "queued",
      text: `${c.queued} queued${c.paused ? ", paused" : ""}`,
    });
  if (c.failed) parts.push({ key: "failed", text: `! ${c.failed} failed` });
  if (c.landed && !c.running && !c.queued && !c.needs) parts.push({ key: "landed", text: `✓ ${c.landed} landed` });
  if (c.needs) parts.push({ key: "needs", text: `${c.needs} needs you` });
  return parts;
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
