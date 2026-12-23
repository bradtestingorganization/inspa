/** Chat's motion: a message, a progress line or a card that arrives while you watch rises 6 px and fades in; what was there when the chat opened is still. */
import { dur, prefersReducedMotion, springLinear, springs } from "@inspa/kit/motion";
import { useEffect, type RefObject } from "react";

const GLIDE = springLinear(springs.glide);
const PARTS = ".ed-entry, .ed-entry > *, .ed-steps > li";

/** What of a change to the chat arrives: the outermost parts, and nothing when a whole chat was drawn or a message only took its saved form. */
export function arrived(records: readonly Pick<MutationRecord, "addedNodes" | "removedNodes">[]): HTMLElement[] {
  const parts = (key: "addedNodes" | "removedNodes") =>
    records.flatMap((r) => [...r[key]]).filter((n): n is HTMLElement => n instanceof HTMLElement && n.matches(PARTS));
  const entries = parts("addedNodes").filter((n) => n.matches(".ed-entry"));
  if (entries.length > 1 || (entries.length && parts("removedNodes").length)) return [];
  const added = parts("addedNodes");
  return added.filter((n) => n.isConnected && !added.some((o) => o !== n && o.contains(n)));
}

/** `view` is what the chat shows in `ref`; a new one is watched afresh. */
export function useArrivals(ref: RefObject<HTMLElement | null>, view: unknown): void {
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof MutationObserver === "undefined" || typeof el.animate !== "function") return;
    const seen = new MutationObserver((records) => {
      const still = prefersReducedMotion();
      for (const n of arrived(records))
        n.animate(
          [
            { opacity: 0, ...(still ? {} : { transform: "translateY(6px)" }) },
            { opacity: 1, ...(still ? {} : { transform: "none" }) },
          ],
          still ? { duration: dur.fade } : { duration: dur.glide, easing: GLIDE },
        );
    });
    seen.observe(el, { childList: true, subtree: true });
    return () => seen.disconnect();
  }, [ref, view]);
}
