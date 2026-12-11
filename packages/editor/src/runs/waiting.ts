/**
 * RN-3 the Waiting card (master doc › E11 Runs, "Every part, specified"): a run another run's lease holds. It says
 * whose run holds what it needs, and offers Run in a lane when the host can start one.
 *
 * In the protocol a run held by a lease is `queued` with `waitingOn` (`RunWaitSchema`: the holder and the scope it
 * holds); `waiting` is a run waiting on a person (a question or an approval), whose card is its own. No git words.
 */
import type { RunCard } from "@inspa/protocol";
import type { Run } from "./store.js";

/** What a held run waits for: the run that holds it (when a run), who holds it, and what it holds (a file or element). */
export type RunWait = NonNullable<RunCard["waitingOn"]>;

/** The line a card says when nothing names the holder. */
export const WAITING_FALLBACK = "Another run holds what it needs.";

/** Whether the run waits for another run's lease (not for a person): its card is the Waiting card. */
export function isHeldWait(r: Run): boolean {
  if (r.waitingOn) return r.state === "queued" || r.state === "waiting";
  return r.state === "waiting" && !r.question && !r.needs && !r.plan && !r.options;
}

/**
 * The Waiting card's line: "Maya's run holds InvoiceTable.tsx." A draft file's card names no file (SY-3): "Maya's run
 * holds what it needs." Null when the run isn't waiting on another run.
 */
export function waitingLine(r: Run, simple = false): string | null {
  if (!isHeldWait(r)) return null;
  const w = r.waitingOn;
  if (!w) return WAITING_FALLBACK;
  const holder = w.holder.trim();
  const scope = w.scope.trim();
  if (!holder) return WAITING_FALLBACK;
  if (simple || !scope) return `${holder} holds what it needs.`;
  return `${holder} holds ${scope}.`;
}
