/**
 * The overlay's keys (master doc › E14 SY-1, "Tools" and "Selection and edits"; E06 OV-2, OV-4, OV-14):
 *   ↵ the first child, ⇧↵ the parent, Tab and ⇧Tab the next and previous sibling, walking the frame's cached box tree;
 *   ⌘⇧A every element written at the same place as the selection ("all like this");
 *   I toggles Interact mode, V goes back to Select.
 * They act only when the canvas has the keyboard: not in a text field, not on a focused control or island, never with
 * `defaultPrevented` (OV-10's capture-phase ↵ enters a component instance first, so ↵ on one enters it). Tab and ⇧Tab
 * are taken only with an element selected, so the canvas is never a keyboard trap. No walks in Interact.
 */
import { useEffect } from "react";
import { isTextField } from "../keys.js";
import { childOf, parentOf, sameSource, siblingOf, type BoxTree } from "./hit.js";
import type { ElementRef, OverlayStore } from "./selection.js";

/**
 * Focusable chrome the canvas never takes a key from (Canvas.tsx's CONTROL, plus the islands and panels, and the selection
 * bar, whose roving controls include spans: V3-04, on chrome ↵ and Tab are the focused control's, #1333).
 */
const CHROME =
  "button, a[href], summary, input, select, textarea, [role=button], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=tab], [role=switch], [role=checkbox], [role=radio], [role=tree], [role=treeitem], [role=dialog], .ed-isl, .ed-pop, .ed-rail, .ed-sbar";

export type OverlayKeyAction = { walk: "child" | "parent" | "next" | "prev" } | { matching: true } | { interact: boolean } | null;

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "defaultPrevented" | "isComposing" | "repeat" | "target">;

/** Whether a key on `t` is the canvas's: the page itself, or inside the canvas, and not on a control or chrome. */
export function canvasHasKeys(t: EventTarget | null): boolean {
  if (!t || typeof (t as Element).closest !== "function") return true;
  const el = t as Element;
  if (isTextField(el)) return false;
  if (el.closest(CHROME)) return false;
  return el === el.ownerDocument?.body || el === el.ownerDocument?.documentElement || !!el.closest(".ed-canvas");
}

/** What one key press does on the overlay. Pure, so it is tested without a DOM. */
export function overlayKey(e: KeyLike, s: { selection: readonly ElementRef[]; interact: boolean }): OverlayKeyAction {
  if (e.defaultPrevented || e.isComposing || !canvasHasKeys(e.target)) return null;
  const cmd = e.metaKey || e.ctrlKey;
  if (!cmd && !e.altKey && !e.shiftKey && !e.repeat && (e.code === "KeyI" || e.key === "i" || e.key === "I")) return { interact: !s.interact };
  if (!cmd && !e.altKey && !e.shiftKey && !e.repeat && (e.code === "KeyV" || e.key === "v" || e.key === "V")) return s.interact ? { interact: false } : null;
  if (s.interact || !s.selection.length) return null;
  if (cmd && e.shiftKey && !e.altKey && (e.code === "KeyA" || e.key === "a" || e.key === "A")) return { matching: true };
  if (cmd || e.altKey) return null;
  if (e.key === "Enter") return { walk: e.shiftKey ? "parent" : "child" };
  if (e.key === "Tab") return { walk: e.shiftKey ? "prev" : "next" };
  return null;
}

/** The tree index of `e` in `tree`: the `nth` element written at its source. */
export function indexOf(tree: BoxTree, e: Pick<ElementRef, "src" | "nth">): number | null {
  let nth = 0;
  for (const n of tree.nodes) {
    if (n.box.src !== e.src) continue;
    if (nth === e.nth) return n.i;
    nth++;
  }
  return null;
}

/** Where a walk lands from tree index `i`, or null when there is nowhere to go (a leaf, a root, an only child). */
export function walkTo(tree: BoxTree, i: number, walk: "child" | "parent" | "next" | "prev"): number | null {
  if (walk === "child") return childOf(tree, i);
  if (walk === "parent") return parentOf(tree, i);
  return siblingOf(tree, i, walk === "next" ? 1 : -1);
}

export interface OverlayKeysDeps {
  /** The frame's cached box tree, or null before it came. */
  tree: (frameId: string) => BoxTree | null;
  /** The element ref of tree index `i` on `frameId` (the layer's `refOf`, confined to an entered component). */
  ref: (frameId: string, tree: BoxTree, i: number) => ElementRef | null;
  /** The one like-this count for `el` (#1191, layers/matchingCount.ts likeThisCount), when the layer knows it. */
  likeCount?: (el: ElementRef) => number | null;
}

export function useOverlayKeys(store: OverlayStore, deps: OverlayKeysDeps): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = store.getState();
      const act = overlayKey(e, s);
      if (!act) return;
      if ("interact" in act) {
        e.preventDefault();
        s.setInteract(act.interact);
        return;
      }
      const first = s.selection[0]!;
      const tree = deps.tree(first.frameId);
      const at = tree && indexOf(tree, first);
      if (!tree || at === null || at === undefined) {
        // Tab with no tree to walk keeps its usual meaning; ↵ and ⌘⇧A still belong to the canvas.
        if (act && "walk" in act && (act.walk === "next" || act.walk === "prev")) return;
        e.preventDefault();
        return;
      }
      e.preventDefault();
      if ("matching" in act) {
        const all = sameSource(tree, at)
          .map((i) => deps.ref(first.frameId, tree, i))
          .filter((r): r is ElementRef => !!r);
        if (all.length > 1) {
          s.setLikeAll({
            frameId: first.frameId,
            src: first.src,
            ...(first.usage ? { usage: first.usage } : {}),
            count: deps.likeCount?.(first) ?? all.length,
          });
        }
        return;
      }
      const to = walkTo(tree, at, act.walk);
      const ref = to === null ? null : deps.ref(first.frameId, tree, to);
      if (ref) s.select(ref);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, deps]);
}
