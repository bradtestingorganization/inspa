/**
 * V3-10 MO-HI-8: See changes (the run line's, or the landed toast's) opens History on that turn, the camera glides to
 * the changed frame and its Changed ring pulses once: scale 1 -> 1.02 -> 1 while the ring comes up from .4 to full
 * opacity (history.css `[data-changed-pulse]`, transform and opacity only). Reduced motion: no pulse.
 */

/** Whether opening History at `at` should pulse: only a fresh open on a turn (See changes, the toast), once per open. */
export function shouldPulse(at: number | null, last: number | null | undefined, reduced: boolean): boolean {
  return at !== null && at !== last && !reduced;
}

/** Restart the one-shot pulse on each frame in `ids`; it removes itself when its animation ends. Returns the frames it pulsed. */
export function pulseChanged(ids: readonly string[], root: ParentNode = document): HTMLElement[] {
  const want = new Set(ids);
  const els = [...root.querySelectorAll<HTMLElement>(".ed-fr[data-frame]")].filter((e) => want.has(e.dataset.frame ?? ""));
  for (const el of els) {
    el.removeAttribute("data-changed-pulse");
    void el.offsetWidth; // restart the animation when the same frame pulses again
    el.setAttribute("data-changed-pulse", "");
    const done = (ev: AnimationEvent) => {
      if (ev.animationName !== "ed-changed-pulse") return;
      el.removeAttribute("data-changed-pulse");
      el.removeEventListener("animationend", done);
    };
    el.addEventListener("animationend", done);
  }
  return els;
}
