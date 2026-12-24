/**
 * A screen's audit facts when its frame is not running live (#1225). At the zoom the first open fits to, every frame
 * is a snapshot tile with no page to ask, so the Checks panel and the rail's badge had nothing to read. For such a
 * screen this loads its page in a hidden iframe at the frame's size (in the viewport but transparent, inert and
 * hidden from assistive tech, so the browser doesn't throttle it), asks it `inspa:get-audit` once it says ready, and
 * removes it. One screen at a time; an answer is kept for a short while so the panel and the rail's sweep share it.
 *
 * The hidden page is a real app running, so it counts in the live-frame budget (master doc › E03 SH-3: "how many real
 * apps can run at once is the budget", 8 at most, #1518): it starts only while the canvas runs fewer than MAX_LIVE live
 * frames, and it gives its slot back the moment the canvas fills the budget (it is removed before the next task, with
 * no answer kept), so the canvas plus the reader never run more than MAX_LIVE apps. The next sweep tries again.
 */

const cache = new Map<string, { at: number; elements: unknown[] }>();

/** A Fix changed the source: answers read before it are stale. */
export function forgetHidden(): void {
  cache.clear();
}
