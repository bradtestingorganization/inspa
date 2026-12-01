import { toast } from "../surfaces/toasts.js";

/**
 * "Make it real" on a draft canvas (Terms › Make it real: "Frame menu, people island in drafts"): it opens the repo
 * picker of the canvas's one blank draft (MakeRealChip on its header). With several, the person picks the draft on its
 * own header; with none there is nothing to link yet. The picker drops from `from` (the button pressed), so it shows
 * even when the draft is off-screen. The people island's primary button and ⌘⇧↵ both land here in a draft, never on
 * the hand-off (Decisions › Words).
 */
export function makeItReal(from?: Element | null, root: ParentNode = document): void {
  const chips = root.querySelectorAll<HTMLButtonElement>('[data-testid="editor-frame-make-real"]');
  if (chips.length === 1) {
    const r = from?.getBoundingClientRect();
    if (r) chips[0]!.dataset.anchor = `${Math.round(r.left)},${Math.round(r.bottom + 4)}`;
    return chips[0]!.click();
  }
  toast(chips.length ? "Several drafts here: use Make it real on the one you want" : "Nothing to make real yet: start a draft first");
}
