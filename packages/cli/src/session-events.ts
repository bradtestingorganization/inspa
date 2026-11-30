/**
 * The design session's History on the event socket (#12, `@inspa/protocol` events.ts):
 * - `step.added`: every step added to a session of this project, however it was made (an edit route, the edit
 *   agent, an option picked, `record_step`, a revert), from core's `onStepAdded` ({@link publishStepEvents}). The
 *   step is the one `GET /api/session` lists, without `files` (read them there when needed).
 * - `history.entry` (#879, C11): right after each `step.added`, the History entry that step is part of (a run's turn,
 *   a direct edit, a pick, or for a revert the revert's own entry and then each entry whose changes it took back), as
 *   `GET /api/session/history` lists it, with the counts for the History button; and the same when a held run is
 *   skipped (core's `onRunSkipped`), for the turn that now shows it skipped.
 * - `step.moved`: a History action that moved the files (undo, redo, goto, drop, fork, switch, new, discard), from
 *   session-state.ts's `act`, which knows what changed on disk (`stepMovedEvent` there, published on its `events`).
 */
import { resolve } from "node:path";
import * as core from "@inspa/core";
import { HistoryEntryEventSchema, SessionStepSchema } from "@inspa/protocol";
import type { EventBus } from "./event-bus.js";
import { historyOptions, publicSession } from "./session-state.js";

/**
 * Publish `step.added` and `history.entry` on `events` for every step added to a session under `root`, and
 * `history.entry` for every run skipped there. Returns the unsubscribe.
 * An event the bus refuses is reported on `onError` and never fails the step.
 */
export function publishStepEvents(events: EventBus, root: string, onError?: (e: unknown) => void): () => void {
  const dir = resolve(root);
  const offStep = core.onStepAdded((s, n) => {
    if (resolve(s.root) !== dir) return;
    const step = publicSession(s).steps[n];
    if (!step) return;
    try {
      events.publish({ type: "step.added", sessionId: s.id, step: SessionStepSchema.parse(step) });
    } catch (e) {
      onError?.(e);
    }
    const c = s.checkpoints[n];
    const refs = [{ step: n }, ...(c?.reverts ?? []).map((r) => ({ step: r }))];
    void publishEntries(events, s, refs).catch((e: unknown) => onError?.(e));
  });
  const offSkip = core.onRunSkipped((s, run) => {
    if (resolve(s.root) !== dir) return;
    void publishEntries(events, s, [{ runId: run.runId }]).catch((e: unknown) => onError?.(e));
  });
  return () => {
    offStep();
    offSkip();
  };
}

/** One `history.entry` per entry the refs belong to (each entry once). */
async function publishEntries(events: EventBus, s: core.Session, refs: Array<{ step?: number; runId?: string }>): Promise<void> {
  const entries = core.historyEntries(s, await historyOptions(s));
  const counts = core.historyCounts(s, entries);
  const sent = new Set<string>();
  for (const ref of refs) {
    const entry = core.entryOf(entries, ref);
    if (!entry || sent.has(entry.id)) continue;
    sent.add(entry.id);
    events.publish(HistoryEntryEventSchema.parse({ type: "history.entry", sessionId: s.id, entry, counts }));
  }
}
