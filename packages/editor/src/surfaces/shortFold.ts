/**
 * E14 SY-5 / V3-12 › Window sizes, height under 760: the inspector's sections fold to their headers (CSS, in
 * surfaces.css) and a click on a header opens or closes that one, one open at a time. Headers that already fold their
 * own section (a Fold's button) keep their own click; opening one folds the plain sections, and opening a plain section
 * folds any open Fold (#1355).
 */
import { useEffect, type RefObject } from "react";

const PLAIN_OPEN = ".v-sec:not(.ed-fold)[data-open]";
const FOLD_OPEN_HEAD = ".ed-fold[data-open] > .ed-fold-h > .ed-fold-head";

export function useShortFold(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      const short = typeof window.matchMedia === "function" && window.matchMedia("(max-height: 759px)").matches;
      if (!short || !(e.target instanceof Element)) return;
      // A Fold's own header button: opening it folds the plain sections (the Fold itself shuts the other Folds).
      const foldHead = e.target.closest(".ed-fold-head");
      if (foldHead) {
        if (foldHead.getAttribute("aria-expanded") === "false") for (const s of el.querySelectorAll(PLAIN_OPEN)) s.removeAttribute("data-open");
        return;
      }
      const head = e.target.closest(".v-sec > .v-sh:not(button)");
      const sec = head?.parentElement;
      if (!sec || head?.closest("button, a, input")) return;
      if (e.target.closest("button, a, input") && e.target.closest("button, a, input") !== head) return;
      if (!sec.hasAttribute("data-open")) {
        for (const s of el.querySelectorAll(PLAIN_OPEN)) if (s !== sec) s.removeAttribute("data-open");
        for (const b of el.querySelectorAll<HTMLElement>(FOLD_OPEN_HEAD)) b.click();
      }
      sec.toggleAttribute("data-open");
    };
    el.addEventListener("click", onClick);
    return () => el.removeEventListener("click", onClick);
  }, [root]);
}
