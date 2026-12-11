/**
 * The run scheduler's records as run events (`@inspa/protocol` `RunEventSchema`), for the event socket and the Runs
 * dock (RN-3). {@link schedulerRunEvents} is fed every record the scheduler hands its `onChange` listeners and answers
 * with the events that record adds, so whoever owns the scheduler (the daemon) only publishes them:
 *
 * - first sight of a run → `run.created` (a run seen first after it started is created `queued`, then moved on);
 * - its state, what it waits for (RN-3 Waiting: `waitingOn` while `queued`, or `running` in a lane done working and
 *   waiting to land) or its approval hold changed → `run.state`, with the stop or failure message, RN-10's failure
 *   and RN-7's merge where they apply;
 * - a new question (RN-6) → `run.question`;
 * - its usage changed → `run.cost` (the total so far).
 *
 * A run that ended is forgotten after its last event, so a long session does not grow the map.
 */

import { MAX_RUN_TARGETS, type RunEvent } from "@inspa/protocol";
import { isRunEnded, type RunRecord } from "./scheduler.js";

/** The longest message a `run.state` event carries. */
const MAX_STATE_MESSAGE = 1000;

interface Seen {
  state: RunRecord["state"];
  wait: string;
  approval: string;
  questionId?: string;
  usage: string;
}

/** Copy `obj` without the keys whose value is undefined, so an event never carries `key: undefined`. */
function defined<T extends Record<string, unknown>>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

/** What a record waits for, as its event carries it: only while `queued`, or `running` waiting to land. */
function waitOf(run: RunRecord): RunRecord["waitingOn"] {
  return run.state === "queued" || run.state === "running" ? run.waitingOn : undefined;
}

/**
 * A fresh mapper from scheduler records to run events. `at` is when the change happened (default: now); a run's
 * `run.created` carries its own `queuedAt`.
 */
export function schedulerRunEvents(): (run: RunRecord, at?: string) => RunEvent[] {
  const seen = new Map<string, Seen>();
  return (run, at = new Date().toISOString()) => {
    const out: RunEvent[] = [];
    const base = defined({ runId: run.id, at, parentRunId: run.parentRunId });
    const wait = waitOf(run);
    let was = seen.get(run.id);
    if (!was) {
      const start = run.state === "queued" || run.state === "waiting" || run.state === "running" ? run.state : "queued";
      out.push(
        defined({
          type: "run.created" as const,
          ...base,
          at: run.queuedAt || at,
          prompt: run.prompt.trim() ? run.prompt : "(no prompt)",
          author: defined({ person: run.author.person, agent: run.author.agent, model: run.author.model }),
          state: start,
          targets: run.targets.length ? run.targets.slice(0, MAX_RUN_TARGETS) : undefined,
          waitingOn: start === run.state ? wait : undefined,
        }),
      );
      was = {
        state: start,
        wait: JSON.stringify(start === run.state ? (wait ?? null) : null),
        approval: "null",
        usage: "null",
      };
      seen.set(run.id, was);
    }

    const waitKey = JSON.stringify(wait ?? null);
    const approval = run.state === "waiting" ? (run.needsApproval ?? null) : null;
    const approvalKey = JSON.stringify(approval);
    if (run.state !== was.state || waitKey !== was.wait || approvalKey !== was.approval) {
      const ended = run.state === "failed" || run.state === "stopped";
      const message = ended ? (run.error?.trim() ? run.error.slice(0, MAX_STATE_MESSAGE) : undefined) : undefined;
      out.push(
        defined({
          type: "run.state" as const,
          ...base,
          state: run.state,
          waitingOn: wait,
          needsApproval: approval ?? undefined,
          message,
          failure: run.state === "failed" ? run.failure : undefined,
          merge: run.state === "conflict" ? run.merge : undefined,
        }),
      );
      was.state = run.state;
      was.wait = waitKey;
      was.approval = approvalKey;
    }

    const q = run.question;
    if (q && q.questionId !== was.questionId) {
      out.push(
        defined({
          type: "run.question" as const,
          ...base,
          questionId: q.questionId,
          text: q.text,
          quickAnswers: q.quickAnswers?.length ? q.quickAnswers : undefined,
          target: q.target,
        }),
      );
      was.questionId = q.questionId;
    }

    const usageKey = JSON.stringify(run.usage ?? null);
    if (run.usage && usageKey !== was.usage) {
      out.push({ type: "run.cost", ...base, usage: run.usage });
      was.usage = usageKey;
    }

    if (isRunEnded(run.state)) seen.delete(run.id);
    return out;
  };
}
