// A surface that enters and exits on the kit's liquid recipes (master doc › V3-01 Motion › Five recipes): enter on
// mount, exit while `closing`, enter again (reversing from where it is) when it reopens mid-exit. liquid owns
// data-state and data-motion, so the surface's JSX never sets them. The exit leaves the element in the DOM
// (`remove: false`): React unmounts it once the caller's closing window (at least the 120 ms fade) is over. `y` is the
// enter's from offset in px (liquid's default is 6; the Viewing banner comes down from the top edge at -12).
import { liquid } from "@inspa/kit/motion";
import { type RefObject, useLayoutEffect, useRef } from "react";

type SpringName = "snap" | "glide" | "soft" | "camera";

export function useLiquid(ref: RefObject<HTMLElement | null>, closing: boolean, options: { spring?: SpringName; origin?: string; y?: number } = {}): void {
  const { spring = "glide", origin, y } = options;
  const entered = useRef(false);
  // Layout effect: the first painted frame is already the enter pose, never a full-opacity blink.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (closing) {
      if (!entered.current) return;
      // A width morph (liquid.morph, MO-HI-5) leaves transform-origin at 0 0, its FLIP origin; the exit scales toward
      // the surface's own origin again (the Viewing banner's top centre), never toward its top-left corner.
      if (origin) el.style.transformOrigin = origin;
      void liquid.exit(el, { remove: false });
      return;
    }
    entered.current = true;
    void liquid.enter(el, { spring, ...(origin ? { origin } : {}), ...(y !== undefined ? { y } : {}) });
  }, [ref, closing, spring, origin, y]);
}
