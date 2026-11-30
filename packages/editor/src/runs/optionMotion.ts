// RN-8 motion (E11, docs/polish.md): option frames rise and fade in as they arrive (220 ms, 40 ms apart), and Pick moves
// the winner into the original's place (320 ms FLIP on spring.pick) while the others fold and fade (220 ms).
// Frames sit at canvas `left`/`top` inside the camera's world layer, so the moves use the individual `translate`
// property in canvas units (it composes with any transform and scales with the camera). Transform and opacity only.
import { dur, ease, motionTiming, prefersReducedMotion, spring, stagger } from "@inspa/kit/motion";

/** One frame's arrival: its delay and keyframes. */
export interface ArrivalStep {
  id: string;
  delay: number;
  keyframes: Keyframe[];
}

/** How far an arriving option rises, in canvas px. */
export const RISE = 12;

/** The arrival of `ids` in order: each rises and fades 40 ms after the one before; reduced motion keeps the fade only, together. */
export function arrivalPlan(ids: readonly string[], reduced: boolean): ArrivalStep[] {
  return ids.map((id, k) => ({
    id,
    delay: reduced ? 0 : k * stagger,
    keyframes: reduced
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [
          { opacity: 0, translate: `0 ${RISE}px` },
          { opacity: 1, translate: "0 0" },
        ],
  }));
}

/** A frame's place on the canvas. */
export interface Place {
  x: number;
  y: number;
}

/** How far the winner travels to land on the original, in canvas px. */
export function pickDelta(winner: Place, original: Place): { dx: number; dy: number } {
  return { dx: original.x - winner.x, dy: original.y - winner.y };
}

function frameEl(id: string, root: ParentNode): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-frame="${CSS.escape(id)}"][data-testid="editor-frame"]`);
}

function canAnimate(el: HTMLElement | null): el is HTMLElement {
  return !!el && typeof el.animate === "function";
}

/**
 * Plays the arrival of option frames that were just added to the doc (after React has drawn them). The animation only
 * fills backwards, so the frame ends exactly where the doc puts it and a click during the rise still lands.
 */
export function arriveOptions(ids: readonly string[], root: ParentNode = document): void {
  if (!ids.length || typeof requestAnimationFrame !== "function") return;
  const plan = arrivalPlan(ids, prefersReducedMotion());
  requestAnimationFrame(() => {
    for (const step of plan) {
      const el = frameEl(step.id, root);
      if (!canAnimate(el)) continue;
      el.dataset.arriving = "";
      const a = el.animate(step.keyframes, { duration: dur[3], delay: step.delay, easing: ease.out, fill: "backwards" });
      const done = () => delete el.dataset.arriving;
      a.finished.then(done, done);
    }
  });
}

/**
 * Pick's FLIP: the winner moves onto the original (320 ms, spring.pick) and the losers fold and fade (220 ms). Resolves
 * when the motion is over (at once under reduced motion or with nothing to move), so the caller can then take the
 * option frames off the canvas and the original, now running the winner's code, is what stays.
 */
export function flipPick(winnerId: string, originalId: string | undefined, loserIds: readonly string[], root: ParentNode = document): Promise<void> {
  if (prefersReducedMotion()) return Promise.resolve();
  const runs: Promise<unknown>[] = [];
  const win = frameEl(winnerId, root);
  const orig = originalId ? frameEl(originalId, root) : null;
  if (canAnimate(win) && orig) {
    const { dx, dy } = pickDelta({ x: win.offsetLeft, y: win.offsetTop }, { x: orig.offsetLeft, y: orig.offsetTop });
    win.dataset.picking = "";
    win.style.zIndex = "1";
    const { easing } = motionTiming(spring.pick, dur[4]);
    runs.push(win.animate([{ translate: "0 0" }, { translate: `${dx}px ${dy}px` }], { duration: dur[4], easing, fill: "forwards" }).finished);
  }
  for (const id of loserIds) {
    const el = frameEl(id, root);
    if (!canAnimate(el)) continue;
    runs.push(
      el.animate(
        [
          { opacity: 1, scale: "1" },
          { opacity: 0, scale: "0.96" },
        ],
        { duration: dur[3], easing: ease.exit, fill: "forwards" },
      ).finished,
    );
  }
  // An interrupted or cancelled animation still lets the pick finish, and so does a paused timeline (a hidden window).
  const cap = new Promise<void>((resolve) => setTimeout(resolve, dur[4] + 100));
  return Promise.race([Promise.allSettled(runs).then(() => undefined), cap]);
}
