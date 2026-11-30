/**
 * What Present loads (master doc › E05 FR-14 › Play; classic `presentRoute`): the screen's own URL plus the flag that
 * starts the overlay presenting, so the page shows no outlines, selection or edit tools and cannot edit code. The frame
 * is also sent `inspa:present` on every load (Present.tsx), for an overlay that missed the flag.
 */
import type { Flow } from "../flow/flows.js";

/** `@inspa/protocol`'s PRESENT_QUERY (the editor reads the flag, never the overlay package). */
export const PRESENT_QUERY = "__inspa_present";

/** A frame's URL with the Present flag; the URL as it was when it is not one. */
export function presentSrc(src: string): string {
  try {
    const u = new URL(src);
    u.searchParams.set(PRESENT_QUERY, "1");
    return u.toString();
  } catch {
    return src;
  }
}

/** The pseudo flow "Play from here" plays: the screens the arrows lead to, one after another, from `frame`. */
export const FROM_PREFIX = "from:";

export function playFromHere(arrows: readonly { from: string; to: string }[], frame: string): Flow {
  const steps = [frame];
  for (let at = frame; ; ) {
    const next = arrows.find((a) => a.from === at && !steps.includes(a.to));
    if (!next) break;
    steps.push(next.to);
    at = next.to;
  }
  return { id: FROM_PREFIX + frame, name: "From here", steps };
}
