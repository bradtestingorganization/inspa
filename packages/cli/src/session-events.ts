/**
 * The design session's History on the event socket (#12, `@inspa/protocol` events.ts):
 * - `step.added`: every step added to a session of this project, however it was made (an edit route, the edit
 *   agent, an option picked, `record_step`, a revert), from core's `onStepAdded` ({@link publishStepEvents}). The
 *   step is the one `GET /api/session` lists, without `files` (read them there when needed).
 * - `step.moved`: a History action that moved the files (undo, redo, goto, drop, fork, switch, new, discard), from
 *   session-state.ts's `act`, which knows what changed on disk (`stepMovedEvent` there, published on its `events`).
 */
import { resolve } from "node:path";
import * as core from "@inspa/core";
import { SessionStepSchema } from "@inspa/protocol";
import type { EventBus } from "./event-bus.js";
import { publicSession } from "./session-state.js";

/**
 * Publish `step.added` on `events` for every step added to a session under `root`. Returns the unsubscribe.
 * An event the bus refuses is reported on `onError` and never fails the step.
 */
export function publishStepEvents(events: EventBus, root: string, onError?: (e: unknown) => void): () => void {
  const dir = resolve(root);
  return core.onStepAdded((s, n) => {
    if (resolve(s.root) !== dir) return;
    const step = publicSession(s).steps[n];
    if (!step) return;
    try {
      events.publish({ type: "step.added", sessionId: s.id, step: SessionStepSchema.parse(step) });
    } catch (e) {
      onError?.(e);
    }
  });
}
