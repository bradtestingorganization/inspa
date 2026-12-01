/**
 * V3-06 MO-LS-6, MO-LS-7, MO-LS-12: rows that move FLIP. After every render each row's layout top is compared with the
 * last one: a row that moved slides from where it was on the glide spring (rows below a fold or a removed row slide
 * up, below an unfold slide down), and a row that just appeared fades in from 6 px above. Compositor only (transform,
 * opacity); nothing under reduced motion.
 */
import { useLayoutEffect, useRef, type RefObject } from "react";
import { dur, prefersReducedMotion, springLinear, springs } from "@inspa/kit/motion";

const GLIDE = springLinear(springs.glide);

/** FLIPs the rows (`rows`, keyed by `data-${key}`) inside `list` after every render; a new row fades in from `enter`. */
export function useRowFlip(list: RefObject<HTMLElement | null>, rows: string, key: string, enter: string | false = "translateY(-6px)"): void {
  const last = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) {
      last.current = new Map();
      return;
    }
    const now = new Map<string, number>();
    const animate = last.current.size > 0 && !prefersReducedMotion();
    for (const r of el.querySelectorAll<HTMLElement>(rows)) {
      const id = r.getAttribute(`data-${key}`);
      if (!id) continue;
      const top = r.offsetTop;
      now.set(id, top);
      if (!animate || typeof r.animate !== "function") continue;
      const was = last.current.get(id);
      if (was === undefined) {
        if (enter)
          r.animate(
            [
              { opacity: 0, transform: enter },
              { opacity: 1, transform: "none" },
            ],
            { duration: dur.glide, easing: GLIDE },
          );
      } else if (was !== top) r.animate([{ transform: `translateY(${was - top}px)` }, { transform: "none" }], { duration: dur.glide, easing: GLIDE });
    }
    last.current = now;
  });
}
