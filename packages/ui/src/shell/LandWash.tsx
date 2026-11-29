/**
 * The wash on the frame when a change lands or comes back (#289, the master doc's Polish › Motion spec, "Agent lands"
 * and "Undo, redo"): the canvas kit's `.k-landed` (a blue wash that settles once in 600 ms, ease-out) when a new step
 * lands, and `.k-undone` (the same wash in a neutral tone, 220 ms: undo feels faster than doing) when Undo or Redo
 * moves the session. Reduced motion: the kit shows a still outline instead, and the box goes after the same time.
 *
 * The editor cannot see inside the app's frame, so the box covers the whole frame; the box on exactly what changed is
 * the overlay's (the element is only known inside the frame).
 */
import { useEffect, useRef, useState } from "react";
import type { SessionInfo } from "../api/session.js";
import { DUR } from "../motion.js";

export type LandKind = "landed" | "undone";

export interface Land {
  /** Bumps once per landing, undo or redo, so the box is drawn afresh each time. */
  key: number;
  kind: LandKind;
}

/**
 * What moved between two reads of the session: `landed` when `cur` went up to a step that was not there before,
 * `undone` when Undo took `cur` down or Redo brought back a step that was there before, null when nothing moved, on
 * a switch to another session, or for a direct write (it applies at once: nothing moves). With no session before
 * (the first change makes it), its step lands only when it was made after `since` (ms): a session that was already
 * there when the editor opened lands nothing.
 */
export function landingKind(prev: SessionInfo | null | undefined, next: SessionInfo | null | undefined, since = Infinity): LandKind | null {
  if (!next) return null;
  const step = next.steps.find((s) => s.n === next.cur);
  if (!prev) return step && next.cur > 0 && !step.direct && Date.parse(step.at) >= since ? "landed" : null;
  if (prev.id !== next.id || prev.cur === next.cur) return null;
  if (next.cur < prev.cur) return "undone";
  const before = prev.steps.find((s) => s.n === next.cur);
  if (before && step && before.at === step.at) return "undone";
  return step?.direct ? null : "landed";
}

/** The session's last landing, for CanvasArea's wash: null until something lands or comes back. */
export function useLand(session: SessionInfo | null | undefined): Land | null {
  const last = useRef(session);
  const [since] = useState(() => Date.now());
  const [land, setLand] = useState<Land | null>(null);
  useEffect(() => {
    const kind = landingKind(last.current, session, since);
    last.current = session;
    if (kind) setLand((l) => ({ key: (l?.key ?? 0) + 1, kind }));
  }, [session, since]);
  return land;
}

/** How long the box stays when no animationend comes (reduced motion: the kit's still outline does not animate). */
export const LAND_MS: Record<LandKind, number> = { landed: DUR.settle, undone: DUR[3] };

/** One wash over the frame, once: it takes itself away on animationend, or after LAND_MS. */
export function LandWash({ kind }: { kind: LandKind }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDone(true), LAND_MS[kind]);
    return () => clearTimeout(t);
  }, [kind]);
  if (done) return null;
  return (
    <div
      className={kind === "landed" ? "k-landed" : "k-undone"}
      style={{ inset: 0, zIndex: 2 }}
      aria-hidden="true"
      data-testid="land-wash"
      data-kind={kind}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setDone(true);
      }}
    />
  );
}
