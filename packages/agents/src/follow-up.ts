/**
 * Follow up on a run (#197, master doc › Agentic features › "Many prompts" › Follow up on a run): the designer
 * replies to a finished run ("tighter", "now the footer too") and it continues with what it already knows, as a new
 * run that follows the first and lands as its own step.
 *
 * This file is the scheduler-independent part: what a follow-up inherits from its parent, which commit it starts
 * from, whether it waits for the parent, and the context its agent gets. The run scheduler (#13) owns the run
 * records, leases and the queue; it calls `planFollowUp` when `runs.followUp` arrives and `followUpBase` again once
 * a parent that was still going has ended.
 *
 * Context: the Claude adapter resumes the parent's warm conversation when it is still alive (`claude-warm`), and the
 * prompt then adds only the request (`followUp` in `EditPromptOptions`, tokens resent only when they changed).
 * Otherwise (a cold Claude, Codex, Cursor, the fake agent) the prompt carries the parent's prompt and the summary of
 * its steps as the history block (`describeHistory`), newest first and capped like the session's history.
 */
import type { RunState } from "@inspa/protocol";
import { capHistory, historyStep, MAX_HISTORY_BYTES } from "./history.js";
import type { DrawnMark, EditHistoryStep, MentionRefs } from "./adapter.js";

/** A run's states: `@inspa/protocol`'s `RunStateSchema` (master doc › AG-Runtime › "The run record"). */
export type { RunState };

/** States a run is still going in: a follow-up to it queues behind it. */
export const ACTIVE_RUN_STATES: readonly RunState[] = ["queued", "waiting", "running", "landing"];

/** States a follow-up can start from: the parent left commits behind to build on. */
export const FOLLOWABLE_RUN_STATES: readonly RunState[] = ["landed", "conflict", "stopped"];

/** One step a run made, as the follow-up's history needs it. */
export interface RunStepInfo {
  /** Files the step changed, root-relative. */
  files: string[];
  /** The agent's summary of the step. */
  summary?: string;
  /** The step's unified diff, when kept. */
  diffs?: Array<{ file: string; diff: string }>;
}

/** What a follow-up reads of its parent run (a subset of the run record). */
export interface ParentRun {
  id: string;
  sessionId?: string;
  author: { person?: string; agent: string; model?: string };
  prompt: string;
  /** The elements it was asked about, `file:line[:col]`. */
  targets: string[];
  /** The component of the first target, for the history line. */
  component?: string;
  scope: { files: string[]; elements: string[] };
  lane: string;
  state: RunState;
  /** The session commit it started from. */
  base: string;
  /** The tip of `refs/inspa/runs/<id>`. */
  head?: string;
  /** The session commit its last step landed as (set once `landed`). */
  landedHead?: string;
  steps: RunStepInfo[];
  /** The parent's own parent, for a follow-up of a follow-up. */
  parentRunId?: string;
}

/** What the designer sends with `runs.followUp`. */
export interface FollowUpInput {
  prompt: string;
  marks?: DrawnMark[];
  mentions?: MentionRefs;
}

/** The new run a follow-up becomes, before the scheduler gives it an id and a lease. */
export interface FollowUpPlan {
  parentRunId: string;
  sessionId?: string;
  prompt: string;
  marks?: DrawnMark[];
  mentions?: MentionRefs;
  author: ParentRun["author"];
  targets: string[];
  scope: ParentRun["scope"];
  lane: string;
  /** `queued`: the parent is still going, so the base is not known yet; `ready`: it can be leased now. */
  state: "queued" | "ready";
  /** The commit it starts from; absent while `queued` (ask `followUpBase` again when the parent ends). */
  base?: string;
  /** The parent as history for an adapter without its warm conversation, newest step first. */
  history: EditHistoryStep[];
}

export class FollowUpError extends Error {
  constructor(
    readonly reason: "invalid-request" | "not-followable",
    message: string,
  ) {
    super(message);
  }
}

/**
 * The commit a follow-up of `parent` starts from: the landed head of a landed run, or the run's own head ref when it
 * ended `conflict` or `stopped` (its steps stay there). Undefined while the parent is still going.
 * Throws `not-followable` for a parent that failed or left nothing to build on.
 */
export function followUpBase(parent: ParentRun): string | undefined {
  if (ACTIVE_RUN_STATES.includes(parent.state)) return undefined;
  if (parent.state === "landed") {
    const at = parent.landedHead ?? parent.head;
    if (at) return at;
  } else if (parent.state === "conflict" || parent.state === "stopped") {
    if (parent.head) return parent.head;
    if (parent.state === "stopped") return parent.base; // stopped before its first step: nothing of its own yet
  }
  throw new FollowUpError("not-followable", `Run ${parent.id} ${parent.state === "failed" ? "failed" : `ended ${parent.state}`} with nothing to follow up on`);
}

/**
 * The parent run as the history block of the follow-up's prompt: one entry with the parent's prompt and its steps'
 * files, summaries and diffs, newest first, capped to `maxBytes` like the session history.
 */
export function followUpHistory(parent: ParentRun, maxBytes = MAX_HISTORY_BYTES): EditHistoryStep[] {
  const steps = parent.steps.length ? parent.steps : [{ files: [] }];
  const entries = steps.map((s, i) =>
    historyStep({
      prompt: steps.length > 1 ? `${parent.prompt} (step ${i + 1} of ${steps.length})` : parent.prompt,
      ...(parent.targets[0] ? { src: parent.targets[0] } : {}),
      ...(parent.component ? { component: parent.component } : {}),
      files: s.files,
      ...(s.summary ? { summary: s.summary } : {}),
      ...(s.diffs ? { diffs: s.diffs } : {}),
    }),
  );
  return capHistory(entries.reverse(), maxBytes);
}

/**
 * Plan a follow-up of `parent`: it inherits the parent's targets, scope, author (agent and model) and lane; it is
 * based on the parent's landed head (or its head ref after `conflict`/`stopped`); a parent still going makes it
 * `queued` behind it. Throws `invalid-request` for an empty prompt and `not-followable` for a failed parent.
 */
export function planFollowUp(parent: ParentRun, input: FollowUpInput): FollowUpPlan {
  const prompt = input.prompt.trim();
  if (!prompt) throw new FollowUpError("invalid-request", "A follow-up needs a prompt");
  const base = followUpBase(parent);
  return {
    parentRunId: parent.id,
    ...(parent.sessionId ? { sessionId: parent.sessionId } : {}),
    prompt,
    ...(input.marks?.length ? { marks: input.marks } : {}),
    ...(input.mentions ? { mentions: input.mentions } : {}),
    author: { ...parent.author },
    targets: [...parent.targets],
    scope: { files: [...parent.scope.files], elements: [...parent.scope.elements] },
    lane: parent.lane,
    state: base === undefined ? "queued" : "ready",
    ...(base !== undefined ? { base } : {}),
    history: followUpHistory(parent),
  };
}

/**
 * How the follow-up's agent gets the parent's context: `warm` when the Claude adapter still holds the parent's
 * conversation (the prompt then adds only the request, `followUp` in `EditPromptOptions`), else `history` (the
 * parent's prompt and step summary in the prompt). `tokensChanged`: the design tokens differ from the ones the
 * warm conversation was primed with, so they are listed again.
 */
export function followUpContext(
  agent: string,
  warm: { alive: boolean; tokensChanged: boolean } | undefined,
): { kind: "warm"; tokensChanged: boolean } | { kind: "history" } {
  if (agent === "claude" && warm?.alive) return { kind: "warm", tokensChanged: warm.tokensChanged };
  return { kind: "history" };
}
