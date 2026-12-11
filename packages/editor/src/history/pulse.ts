/**
 * V3-10 MO-HI-8: See changes (the run line's, or the landed toast's) opens History on that turn, the camera glides to
 * the changed frame and its Changed ring pulses once: scale 1 -> 1.02 -> 1 while the ring comes up from .4 to full
 * opacity (history.css `[data-changed-pulse]`, transform and opacity only). Reduced motion: no pulse.
 */

/** Whether opening History at `at` should pulse: only a fresh open on a turn (See changes, the toast), once per open. */
export function shouldPulse(at: number | null, last: number | null | undefined, reduced: boolean): boolean {
  return at !== null && at !== last && !reduced;
}

/**
 * Restart the one-shot pulse on each frame in `ids`; it removes itself when its animation ends. Returns the frames it
 * pulsed. The mark goes on in the next frame, never through a forced layout: History is mounting and the camera is
 * starting its glide in this one, and a synchronous reflow here was a 80-140 ms long task (polish pass, #880).
 */
export function pulseChanged(ids: readonly string[], root: ParentNode = document, frame: (cb: () => void) => void = nextFrame): HTMLElement[] {
  const want = new Set(ids);
  const els = [...root.querySelectorAll<HTMLElement>(".ed-fr[data-frame]")].filter((e) => want.has(e.dataset.frame ?? ""));
  for (const el of els) {
    el.removeAttribute("data-changed-pulse"); // a second open restarts it: off in this frame, on in the next
    frame(() => {
      el.setAttribute("data-changed-pulse", "");
      const done = (ev: AnimationEvent) => {
        if (ev.animationName !== "ed-changed-pulse") return;
        el.removeAttribute("data-changed-pulse");
        el.removeEventListener("animationend", done);
      };
      el.addEventListener("animationend", done);
    });
  }
  return els;
}

function nextFrame(cb: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(cb));
}
