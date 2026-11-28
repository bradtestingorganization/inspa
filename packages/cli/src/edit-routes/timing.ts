/**
 * Edit timing on the server side (#1372): what `runEdit` cannot know.
 *
 *  - `doneMs`: when Inspa finished its own work (the step is checkpointed).
 *  - `reloadMs`: when the app's hot reload was seen. The app frame tells the Inspa UI (the Vite
 *    plugin's client posts `inspa:hot-update` after each applied update), and the UI passes it on:
 *
 *      POST /api/timing/reloaded {}  →  { ok: true, recorded: boolean }
 *
 *    The server stamps its own clock when the request arrives, so the browser's clock never
 *    matters. A reload counts for the last edit when it comes after that edit's first write and
 *    no later than `RELOAD_WINDOW_MS` after its step was recorded; only the first one counts.
 *
 * One `EditTimings` per server (it lives in the shared edit state), so agent edits and the direct
 * edit routes (text, props) are tracked the same way.
 */
import { checkpoint, updateCheckpointTiming, type Checkpoint, type CheckpointInput, type EditTiming, type Session } from "@inspa/core";

/** A hot reload seen later than this after the step was recorded belongs to something else. */
export const RELOAD_WINDOW_MS = 15_000;

/** The edit whose hot reload is being waited for. */
export interface TrackedEdit {
  /** Epoch ms the request arrived. */
  queuedAt: number;
  /** Epoch ms of the first file write, once there was one. */
  firstWriteAt?: number;
  session?: Session;
  /** The step's checkpoint time, once it exists. */
  stepAt?: string;
  recordedAt?: number;
  reloadAt?: number;
}

export class EditTimings {
  private last: TrackedEdit | undefined;

  /** An edit was queued; it replaces the one tracked before. */
  begin(queuedAt: number = Date.now()): TrackedEdit {
    this.last = { queuedAt };
    return this.last;
  }

  /** The edit wrote its first file: a reload from here on is its reload. */
  wrote(t: TrackedEdit, at: number = Date.now()): void {
    t.firstWriteAt ??= at;
  }

  /** The step exists: stamp when Inspa finished, and the reload if it was already seen. */
  async recorded(t: TrackedEdit, session: Session, stepAt: string, now: number = Date.now()): Promise<void> {
    t.session = session;
    t.stepAt = stepAt;
    t.recordedAt = now;
    const patch = { doneMs: now - t.queuedAt, ...(t.reloadAt !== undefined ? { reloadMs: t.reloadAt - t.queuedAt } : {}) };
    await updateCheckpointTiming(session, stepAt, patch).catch(() => false);
  }

  /** The UI saw the app hot-reload. True when that is now on the last edit's step. */
  async reloadSeen(now: number = Date.now()): Promise<boolean> {
    const t = this.last;
    if (!t || t.reloadAt !== undefined || t.firstWriteAt === undefined || now < t.firstWriteAt) return false;
    if (t.recordedAt !== undefined && now - t.recordedAt > RELOAD_WINDOW_MS) return false;
    t.reloadAt = now;
    // Seen while the edit still runs: `recorded` writes it with the step.
    if (!t.session || !t.stepAt) return false;
    return updateCheckpointTiming(t.session, t.stepAt, { reloadMs: now - t.queuedAt }).catch(() => false);
  }
}

/**
 * Checkpoint a direct edit (no agent: Inspa wrote the change itself) with its timing, and
 * track it for the hot reload. `wroteAt` is when the file was written.
 */
export async function checkpointDirect(
  timings: EditTimings,
  session: Session,
  input: CheckpointInput,
  queuedAt: number,
  wroteAt: number = Date.now(),
): Promise<Checkpoint> {
  const tracked = timings.begin(queuedAt);
  timings.wrote(tracked, wroteAt);
  const timing: EditTiming = { queuedAt: new Date(queuedAt).toISOString(), mode: "direct", firstWriteMs: Math.max(0, wroteAt - queuedAt) };
  const cp = await checkpoint(session, { ...input, timing });
  await timings.recorded(tracked, session, cp.at);
  return cp;
}
