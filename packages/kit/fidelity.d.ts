// Types for @inspa/kit/fidelity (fidelity.js): the fidelity dial's levels and the frame layer (#447, FR-18).

/** A level of the fidelity dial: Lo-fi (a wireframe), Mid (real type and layout in greyscale), Real (as it ships). */
export type Fidelity = "lo-fi" | "mid" | "real";

/** The levels, in the dial's order (left to right) and ⇧F's. */
export declare const FIDELITIES: readonly ["lo-fi", "mid", "real"];

/** What the dial says for each level. */
export declare const FIDELITY_LABELS: { readonly "lo-fi": "Lo-fi"; readonly mid: "Mid"; readonly real: "Real" };

/** The level a frame shows when nobody picked one. */
export declare const DEFAULT_FIDELITY: "real";

/** The attribute on the frame's root element that fidelity.css reads; absent at Real. */
export declare const FIDELITY_ATTRIBUTE: "data-inspa-fidelity";

/** ⇧F as the app shows it (a Tooltip `shortcut`). */
export declare const FIDELITY_SHORTCUT: "⇧F";
/** ⇧F as ARIA spells it (`aria-keyshortcuts`). */
export declare const FIDELITY_ARIA_SHORTCUT: "Shift+F";

export declare function isFidelity(value: unknown): value is Fidelity;

/** The next level for ⇧F: Lo-fi → Mid → Real → Lo-fi. Anything that is not a level counts as Real. */
export declare function nextFidelity(level: string): Fidelity;

/** The level a frame shows: its own when it has one, else the canvas's, else Real. Unknown values are ignored. */
export declare function fidelityOf(frame: string | null | undefined, canvas?: string | null | undefined): Fidelity;

/** The parts of a KeyboardEvent isFidelityShortcut reads. */
export interface FidelityKey {
  key: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  target?: EventTarget | null;
}

/** Whether a key press is ⇧F: Shift and F alone, not a repeat, not typed into a text field (E14 › SY-1). */
export declare function isFidelityShortcut(event: FidelityKey): boolean;

/** The dial's own keys, as a radio group: → ↓ next, ← ↑ previous (wrapping), Home Lo-fi, End Real; null otherwise. */
export declare function fidelityForKey(key: string, level: string): Fidelity | null;

/**
 * Draw `doc` (a frame's document) at `level`: Lo-fi and Mid set `data-inspa-fidelity` on its root and keep `css` (the
 * text of @inspa/kit/fidelity.css) in one <style>; Real removes both. Idempotent. Returns the level drawn.
 */
export declare function applyFidelity(doc: Document, level: string, css: string): Fidelity;
