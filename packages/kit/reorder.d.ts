// Types for @inspa/kit/reorder (reorder.js): drag to reorder, POL-Motion's 180 ms --ease-out neighbour FLIP (#298).

/** POL-Motion's 180 ms for drag to reorder (reorder.css's --reorder-dur; tokens.css has no 180 ms duration). */
export declare const REORDER_MS: 180;

export interface ReorderOptions {
  /** The drop, or a ⌥↑ / ⌥↓ move: reorder your own data. Not called on Esc or when the item lands where it was. */
  onMove(from: number, to: number): void;
  /** The items: a selector inside the list, or a function returning them in order. Default: the list's children. */
  items?: string | (() => HTMLElement[]);
  /** "y" (default) for a vertical list, "x" for a horizontal one (⌥← / ⌥→ then move an item). */
  axis?: "y" | "x";
  /** What the polite live region says after a move. Default: "Moved to position 2 of 3." */
  announce?(to: number, count: number, item: HTMLElement): string;
  /** The view store's reduced-motion switch, when the caller has one. Default: prefersReducedMotion() of motion.js. */
  reducedMotion?: boolean | (() => boolean);
}

export interface Reorder {
  /** Stop listening, cancel a drag in progress and remove the live region. */
  destroy(): void;
}

/**
 * Make `list`'s items reorderable. A press that travels 3 px lifts the item (`data-lifted`), which then follows the
 * pointer with no transition; the neighbours FLIP into their new slots over 180 ms with --ease-out (transform only,
 * Web Animations API); Esc puts it back; the drop calls `onMove(from, to)`. Under reduced motion the neighbours jump.
 */
export declare function createReorder(list: HTMLElement, options: ReorderOptions): Reorder;
