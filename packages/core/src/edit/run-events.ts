/**
 * Run events into run cards (#314, master doc › Canvas screens › E00 Editor overhaul and C05 Agent): the engine's
 * policy for the run cards above the command bar and the inspector's run view. The events and the card are the
 * contract in `@inspa/protocol` (`RunEventSchema`, `RunCardSchema`); this is how they are made and folded.
 *
 * {@link applyRunEvent} folds the events into {@link RunCard}s, the session store's mirror of the runs.
 * {@link editRunEvents} turns today's edit stream (`POST /api/edit`, core `runEdit`'s events) into run events, so the
 * cards work with the one run inspa makes today, before the run scheduler (#13) emits these itself.
 */

import {
  ENDED_RUN_STATES,
  type EditStreamItem,
  MAX_RUN_LINE,
  MAX_RUN_PLAN_STEPS,
  MAX_RUN_TARGETS,
  type RunCard,
  type RunEvent,
  type RunGuest,
} from "@inspa/protocol";
import { sumOnSystem } from "./check-pass.js";

/**
 * The run card has ended: landed, failed or stopped. Not the scheduler's `isRunEnded` (agent/scheduler.ts), which also
 * counts `conflict`: a card in conflict still needs the designer, so it stays live.
 */
export function isRunCardEnded(state: RunCard["state"]): boolean {
  return (ENDED_RUN_STATES as readonly string[]).includes(state);
}

/** Copy `obj` without the keys whose value is undefined, so a card never carries `key: undefined`. */
function defined<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

function applyToCard(card: RunCard, e: Exclude<RunEvent, { type: "run.created" }>): RunCard {
  const ended = isRunCardEnded(card.state);
  switch (e.type) {
    case "run.cost":
      return defined({ ...card, usage: e.usage, today: e.today ?? card.today, updatedAt: e.at });
    case "run.question":
      // The run asks and waits (RN-6); it never guesses past the question.
      if (ended) return card;
      return defined({
        ...card,
        state: "waiting",
        question: defined({ questionId: e.questionId, text: e.text, quickAnswers: e.quickAnswers, target: e.target }),
        activity: undefined,
        updatedAt: e.at,
      });
    case "run.check": {
      if (ended) return card;
      const blocking = e.check.findings.filter((f) => f.blocking).length;
      return defined({
        ...card,
        check: defined({ attempt: e.check.attempt, passed: e.check.passed, blocking, retrying: e.retrying, marked: e.marked }),
        // A look that sends the agent back is replaced by the retry's: only the look a step lands with counts.
        score: e.retrying ? card.score : sumOnSystem([card.score, e.check.score]),
        updatedAt: e.at,
      });
    }
    case "run.progress":
      if (ended) return card;
      return defined({
        ...card,
        step: e.step ?? card.step,
        parts: e.parts ?? card.parts,
        file: e.file ?? card.file,
        activity: e.activity ?? card.activity,
        updatedAt: e.at,
      });
    case "run.state": {
      if (ended) return card;
      const endsNow = isRunCardEnded(e.state);
      return defined({
        ...card,
        state: e.state,
        headline: e.headline ?? card.headline,
        // What it waits for only means something while it is queued, or running in a lane that is done and waits
        // for the holder's lease to land; a `running` event without it means it no longer waits.
        waitingOn: e.state === "queued" ? (e.waitingOn ?? card.waitingOn) : e.state === "running" ? e.waitingOn : undefined,
        // Held for the designer while it waits; any other state ends the hold.
        needsApproval: e.needsApproval ?? (e.state === "waiting" ? card.needsApproval : undefined),
        guest: e.guest ?? card.guest,
        // A question stands while the run waits on it; the run going on means it was answered.
        question: e.state === "waiting" ? card.question : undefined,
        // Both versions stand while it is in conflict; the failure is kept on the ended card.
        merge: e.state === "conflict" ? (e.merge ?? card.merge) : undefined,
        failure: e.state === "failed" ? e.failure : undefined,
        // Nothing is going on in an ended run.
        activity: endsNow ? undefined : card.activity,
        message: e.message ?? card.message,
        updatedAt: e.at,
      });
    }
  }
}

/**
 * The cards after one event, in the order the runs were created. `run.created` adds a card (a repeated one is
 * ignored); any other event changes its run's card, and is ignored for a run with no card (created before the
 * editor connected) and, except `run.cost`, for a run that has ended. Returns `cards` itself when nothing changed.
 */
export function applyRunEvent(cards: readonly RunCard[], e: RunEvent): readonly RunCard[] {
  const i = cards.findIndex((c) => c.id === e.runId);
  if (e.type === "run.created") {
    if (i !== -1) return cards;
    const card: RunCard = defined({
      id: e.runId,
      parentRunId: e.parentRunId,
      prompt: e.prompt,
      author: e.author,
      state: e.state,
      targets: e.targets,
      plan: e.plan,
      waitingOn: e.state === "queued" ? e.waitingOn : undefined,
      createdAt: e.at,
      updatedAt: e.at,
    });
    return [...cards, card];
  }
  const card = cards[i];
  if (!card) return cards;
  const next = applyToCard(card, e);
  if (next === card) return cards;
  return cards.map((c, j) => (j === i ? next : c));
}

// ── today's edit stream as run events ──

/** The first line of `s`, trimmed and cut to {@link MAX_RUN_LINE} with "…"; undefined when blank. */
function oneLine(s: string | undefined): string | undefined {
  const line = s
    ?.split(/\r?\n/)
    .find((l) => l.trim() !== "")
    ?.trim();
  if (!line) return undefined;
  return line.length > MAX_RUN_LINE ? `${line.slice(0, MAX_RUN_LINE - 1).trimEnd()}…` : line;
}

export interface EditRunOptions {
  /** Who asked (the host's git `user.name`). */
  person?: string;
  /** The model the agent runs on, when known before the run reports it. */
  model?: string;
  /** The approved plan's steps (Plan first), when the edit carries one. */
  plan?: readonly string[];
  /** A follow-up's parent run. */
  parentRunId?: string;
  /** A guest's run (RN-5, PP-8, #198): who asked and the sandbox it ran in, shown on its approval card. */
  guest?: RunGuest;
}

/**
 * Turns one edit's stream (`POST /api/edit` with `Accept: application/x-ndjson`, or core `runEdit`'s events) into run
 * events, one call per item, in order. `at` is when the item arrived (only `started` carries its own time).
 *
 * - `started` → `run.created`, running, with the selection's elements as targets and the approved plan.
 * - The agent's `status`, `tool` and `file-changed` output → `run.progress` with what it is doing (and the file).
 *   Its prose (`text`) is left to the inspector's terminal.
 * - `group` (a multi-file multi-selection, one call per file at the same time) → `run.progress` with the parts done
 *   and failed. Parts are not steps: today's stream says nothing of plan steps, so `step` stays where it started.
 * - `done` → `run.check` for each look of the check pass when it ran (the failed first one `retrying`, the one it
 *   lands with `marked` when it still fails), `run.cost` when the agent reported usage, then `run.state`: `landed`, or
 *   `waiting` with `needsApproval` when ask first held it (and, for a guest's run, `guest`: RN-5's guest and sandbox).
 * - `error` → `run.state` `stopped` (cancelled) or `failed`, with its message, and with `failure` (RN-10) when the
 *   edit held its step back.
 */
export function editRunEvents(options: EditRunOptions = {}): (item: EditStreamItem, at: string) => RunEvent[] {
  const parentRunId = options.parentRunId;
  const groups = new Map<number, "queued" | "running" | "done" | "failed">();
  let groupsOf = 0;
  const base = (runId: string, at: string) => (parentRunId ? { runId, at, parentRunId } : { runId, at });

  return (item, at) => {
    switch (item.type) {
      case "started": {
        const targets = [item.selection.src, ...(item.selection.also ?? []).map((a) => a.src)].slice(0, MAX_RUN_TARGETS);
        const plan = options.plan
          ?.map(oneLine)
          .filter((s): s is string => s !== undefined)
          .slice(0, MAX_RUN_PLAN_STEPS);
        const author = defined({ person: options.person, agent: item.agent, model: options.model });
        return [
          defined({
            type: "run.created" as const,
            ...base(item.jobId, item.at),
            prompt: item.prompt,
            author,
            state: "running" as const,
            targets,
            plan: plan?.length ? plan : undefined,
          }),
        ];
      }
      case "agent-output": {
        const ev = item.event;
        if (ev.type === "text") return [];
        const activity = oneLine(ev.message);
        const file = ev.type === "file-changed" ? ev.file : undefined;
        if (!activity && !file) return [];
        return [defined({ type: "run.progress" as const, ...base(item.jobId, at), activity, file })];
      }
      case "group": {
        groups.set(item.index, item.state);
        groupsOf = Math.max(groupsOf, item.of);
        const states = [...groups.values()];
        const parts = { of: groupsOf, done: states.filter((s) => s === "done").length, failed: states.filter((s) => s === "failed").length };
        const file = item.state === "running" ? item.file : undefined;
        return [defined({ type: "run.progress" as const, ...base(item.jobId, at), parts, file })];
      }
      case "done": {
        const out: RunEvent[] = [];
        if (item.check) {
          if (item.check.first) out.push({ type: "run.check", ...base(item.jobId, at), check: item.check.first, retrying: true });
          out.push({ type: "run.check", ...base(item.jobId, at), check: item.check.result, ...(item.check.marked ? { marked: true as const } : {}) });
        }
        if (item.usage) out.push({ type: "run.cost", ...base(item.jobId, at), usage: item.usage });
        out.push(
          defined({
            type: "run.state" as const,
            ...base(item.jobId, at),
            state: item.needsApproval ? ("waiting" as const) : ("landed" as const),
            needsApproval: item.needsApproval,
            guest: item.needsApproval ? options.guest : undefined,
            headline: oneLine(item.headline),
          }),
        );
        return out;
      }
      case "error":
        return [
          defined({
            type: "run.state" as const,
            ...base(item.jobId, at),
            state: item.reason === "cancelled" ? ("stopped" as const) : ("failed" as const),
            message: item.message.slice(0, 1000),
            // RN-10: the step held back and the choices, only when the edit really held it back (never on a stop).
            failure: item.reason === "cancelled" ? undefined : item.failure,
          }),
        ];
      default:
        return [];
    }
  };
}
