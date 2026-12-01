// A surface that enters and exits on the kit's liquid recipes (master doc › V3-01 Motion › Five recipes): enter on
// mount, exit while `closing`, enter again (reversing from where it is) when it reopens mid-exit. liquid owns
// data-state and data-motion, so the surface's JSX never sets them. The exit leaves the element in the DOM
// (`remove: false`): React unmounts it once the caller's closing window (at least the 120 ms fade) is over.
import { liquid } from "@inspa/kit/motion";
import { type RefObject, useLayoutEffect, useRef } from "react";

type SpringName = "snap" | "glide" | "soft" | "camera";

export function useLiquid(
  ref: RefObject<HTMLElement | null>,
  closing: boolean,
  options: { spring?: SpringName; origin?: string } = {},
): void {
  const { spring = "glide", origin } = options;
  const entered = useRef(false);
  // Layout effect: the first painted frame is already the enter pose, never a full-opacity blink.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (closing) {
      if (entered.current) void liquid.exit(el, { remove: false });
      return;
    }
    entered.current = true;
    void liquid.enter(el, origin ? { spring, origin } : { spring });
  }, [ref, closing, spring, origin]);
}
