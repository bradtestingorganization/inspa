/**
 * A page or a build that breaks in the middle of a change (FR-8): the change is often half made, so it is told as an
 * error only if it is still broken once the change is done. Until then the frame keeps its last good picture.
 *
 * - A change is under way while the agent works (`working`), and for `graceMs` after anything changed: a hot update, the
 *   build breaking or its error moving on, an edit by hand, an undo.
 * - With nobody at work, nothing is held longer than `maxMs`, however often things change.
 * - A crash is held only where there is something to show in its place (`canKeep`). One already told stays told until the page
 *   is back.
 * - A page that comes back keeps its picture for `lingerMs`: a new load says it is there before it draws, or fails again.
 */
import type { FrameCover } from "@inspa/editor";

export const GRACE_MS = 5000;
export const MAX_HOLD_MS = 30_000;
export const LINGER_MS = 700;

export interface BreakHoldOptions {
  working?: () => boolean;
  /** Whether frame `id` has a picture to keep, or none yet and the agent is still making its page. */
  canKeep?: (id: string, working: boolean) => boolean;
  now?: () => number;
  graceMs?: number;
}

export interface Held {
  /** Frames whose crash is not told yet. */
  crashes: ReadonlySet<string>;
  /** The broken build is not told yet. */
  build: boolean;
  /** Frames that show their last good picture, and why. */
  covers: Readonly<Record<string, FrameCover>>;
  /** Time alone may change the answer: ask again soon. */
  pending: boolean;
}

export interface BreakHold {
  /** Something in the app changed. */
  changed(): void;
  /** The frame's page has nothing of its screen to show. */
  gone(id: string): void;
  /** The frame's page shows its screen, or loads anew. True when it had nothing to show. */
  back(id: string): boolean;
  /** What to hold back, with these frames crashed and this build error (null: the build is fine). */
  look(crashed: readonly string[], buildError: string | null): Held;
}

export function createBreakHold({ working = () => false, canKeep = () => false, now = Date.now, graceMs = GRACE_MS }: BreakHoldOptions = {}): BreakHold {
  let changedAt = -Infinity;
  let build: { error: string; since: number } | null = null;
  /** The build was fine before: an error there from the start is not a change half made. */
  let builtOnce = false;
  const gone = new Set<string>();
  const told = new Set<string>();
  const since = new Map<string, number>();
  const lingers = new Map<string, number>();
  let covers: Record<string, FrameCover> = {};
  return {
    changed: () => void (changedAt = now()),
    gone: (id) => void gone.add(id),
    back: (id) => gone.delete(id),
    look(crashed, buildError) {
      const t = now();
      const busy = working();
      if (buildError === null) {
        if (build) changedAt = t;
        build = null;
        builtOnce = true;
      } else if (build?.error !== buildError) {
        if (builtOnce) changedAt = t;
        build = { error: buildError, since: build?.since ?? t };
      }
      if (busy) {
        changedAt = t;
        // The time a break may last starts when the agent is done.
        if (build) build.since = t;
        for (const id of since.keys()) since.set(id, t);
      }
      const settling = (from: number) => t - changedAt < graceMs && t - from < Math.max(MAX_HOLD_MS, graceMs);
      const holdBuild = build !== null && settling(build.since);
      const broken = new Set([...crashed, ...gone]);
      for (const id of [...since.keys()]) if (!broken.has(id)) since.delete(id);
      for (const id of [...told]) if (!crashed.includes(id)) told.delete(id);
      const crashes = new Set<string>();
      const next: Record<string, FrameCover> = {};
      for (const id of broken) {
        if (!since.has(id)) since.set(id, t);
        const keep = canKeep(id, busy);
        const hold = !told.has(id) && keep && settling(since.get(id)!);
        if (crashed.includes(id)) {
          if (hold) crashes.add(id);
          else told.add(id);
        }
        if (hold) next[id] = "updating";
        else if (keep && build && !holdBuild && !told.has(id)) next[id] = "broken";
      }
      for (const [id, why] of Object.entries(covers)) {
        if (next[id] || told.has(id) || broken.has(id)) lingers.delete(id);
        else if (!lingers.has(id)) lingers.set(id, t + LINGER_MS);
        if ((lingers.get(id) ?? -Infinity) > t) next[id] = why;
        else lingers.delete(id);
      }
      covers = next;
      return { crashes, build: holdBuild, covers, pending: holdBuild || Object.keys(next).length > 0 };
    },
  };
}
