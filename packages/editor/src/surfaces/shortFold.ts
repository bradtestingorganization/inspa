/**
 * E14 SY-5, height under 760: the inspector's sections fold to their headers (CSS, in surfaces.css) and a click on a
 * header opens or closes that one. Headers that already fold their own section (a button) keep their own click.
 */
import { useEffect, type RefObject } from "react";

export function useShortFold(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onClick = (e: MouseEvent) => {
      const short = typeof window.matchMedia === "function" && window.matchMedia("(max-height: 759px)").matches;
      if (!short || !(e.target instanceof Element)) return;
      const head = e.target.closest(".v-sec > .v-sh:not(button)");
      const sec = head?.parentElement;
      if (!sec || head?.closest("button, a, input")) return;
      if (e.target.closest("button, a, input") && e.target.closest("button, a, input") !== head) return;
      sec.toggleAttribute("data-open");
    };
    el.addEventListener("click", onClick);
    return () => el.removeEventListener("click", onClick);
  }, [root]);
}
