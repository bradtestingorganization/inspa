/**
 * This window's runs: a small zustand store the host feeds. The host owns the queue and the calls
 * (`packages/ui/src/editor2/hostRuns.ts`); Chat lays each run over its saved message (chats.ts) and asks through
 * {@link RunsCommands}. A run holds only what an event carried.
 */
import type { ReviewAsk, StepCheck } from "@inspa/protocol";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Approval } from "./approval.js";

/** The run states of `@inspa/protocol` (RunStateSchema); "needs you" is a flag on a live card, not a state. */
export type RunState = "queued" | "waiting" | "running" | "landing" | "landed" | "conflict" | "failed" | "stopped";

export interface Run {
  id: string;
  /** The chat it is in and its saved message, once the server says. */
  chat?: string;
  message?: string;
  /** The prompt. */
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
  /** What kind of failure, when the server could tell (`agentErrorKind`, and the edit's `reason`). */
  failKind?: string;
  failReason?: string;
  /** Stop was pressed: it ends as soon as the agent lets go. */
  stopping?: boolean;
  /** It makes three versions: its `activity` says so. */
  asksVersions?: boolean;
  /** The page and element it was sent about, in words ("Invoices"). */
  about?: string;
  /** The pull request comment it was asked to fix. */
  review?: ReviewAsk;
  /** It runs this message again, which it takes the place of. */
  replaces?: string;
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
  /**
   * An open run's plan (#1134; the edit's `plan` event, #1133): the prompt was sent with nothing selected, and the agent
   * says first which screens (`*`: every one) and files it will change. The screens it names wear the run's aura.
   */
  planned?: OpenRunPlan;
  /** RN-8: the options a ×3 run made, waiting for a pick. */
  options?: RunOptions;
  /** When it was sent and when it ended (ms). */
  at: number;
  endedAt?: number;
}

/** An open run's plan: the screens it will change (routes, `*` for every screen) and one line per file. */
export interface OpenRunPlan {
  screens: string[];
  items: Array<{ file: string; screen?: string; why?: string }>;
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
  /** RN-13: what the check pass measured for it; a number the engine couldn't measure is absent. */
  metrics?: {
    onSystem?: number;
    contrastIssues?: number;
    bundleDeltaBytes?: number;
  };
}

export interface RunOptions {
  items: RunOption[];
  /** RN-13: what the options are judged on ("scannability"), shown on every option. */
  criteria?: string[];
  /** The id picked, once the vote is done. */
  picked?: string;
  /** None picked: the page stayed as it is. The run is settled. */
  kept?: boolean;
  /** Why a pick didn't go through. */
  error?: string;
  busy?: boolean;
}

/** Who sent a run when presence names nobody (solo): this tab's person. */
export const SOLO = "you";

/** What Chat's buttons ask the host to do. A command the host leaves out is drawn disabled. */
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
  /** Mix: one more version made from versions `optionIds` of run `id`. */
  combine?: (id: string, optionIds: readonly string[]) => void;
  /** Keep the page as it is: the versions leave the canvas and the run settles ({@link keepOptions}). */
  keep?: (id: string) => void;
  /** Delete one version, with an Undo; without the last one the page stays as it is ({@link keep}). */
  drop?: (id: string, optionId: string) => void;
  /** RN-8: pick option `optionId` of run `id`; the others stay as rejected drafts. */
  pick?: (id: string, optionId: string) => void;
  /** RN-5: land the held step (`/api/runs/approve`) or drop it (`/api/runs/reject`). */
  approve?: (id: string) => void;
  skip?: (id: string) => void;
  /** Drop the held step and ask again for its look only. */
  lookOnly?: (id: string) => void;
  /** Leaves out a change to a part other places use and asks again, for the picked place alone. */
  onlyHere?: (id: string) => void;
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
  /** The last thing said to screen readers (SY-2), with a counter so the same words are said again. */
  said: { text: string; n: number };
}

export interface RunsState extends RunsData {
  add(run: Run): void;
  patch(id: string, patch: Partial<Run>): void;
  remove(id: string): void;
  say(text: string): void;
}

export type RunsStore = StoreApi<RunsState>;

export const RUNS_EMPTY: RunsData = {
  runs: [],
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
    remove: (id) => set((s) => ({ runs: s.runs.filter((r) => r.id !== id) })),
    say: (text) => set((s) => ({ said: { text, n: s.said.n + 1 } })),
  }));
}

const LIVE: readonly RunState[] = ["waiting", "running", "landing", "conflict"];

export function isLive(r: Run): boolean {
  return LIVE.includes(r.state);
}

/** How an options run was decided: a version picked, all of them set aside, or not yet (null). */
export function optionsDecided(r: Pick<Run, "options">): "picked" | "kept" | null {
  if (!r.options) return null;
  if (r.options.picked) return "picked";
  return r.options.kept ? "kept" : null;
}

/** Settles an options run with none picked: nothing changed in the files, so it ends stopped. */
export function keepOptions(r: Run, now: number = Date.now()): Partial<Run> {
  if (!r.options || optionsDecided(r)) return {};
  return { state: "stopped", endedAt: now, activity: undefined, options: { ...r.options, kept: true, busy: false, error: undefined } };
}

export function needsYou(r: Run): boolean {
  return !!r.needs || r.state === "conflict" || (!!r.options && !optionsDecided(r)) || !!r.question;
}
