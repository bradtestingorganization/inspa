// @inspa/kit/fidelity: the fidelity dial's levels and the layer that draws them in a frame (#447, master doc › Canvas
// screens › E15 › FR-18: "Per frame, or the whole canvas. Lo-fi draws the frame through a wireframe layer: greys,
// system type, boxes for images, no shadows. Mid keeps real type and layout in greyscale. Real is the app as it ships.
// A view only: the code never changes. ⇧F cycles; share links keep the setting.").
//
// Two halves, both plain ESM like motion.js:
//   - the editor's: the levels in dial order, their labels, ⇧F's cycle, which level a frame shows (its own, else the
//     canvas's), and whether a key press is ⇧F;
//   - the frame's: applyFidelity(doc, level, css) sets `data-inspa-fidelity` on the frame's root and keeps
//     fidelity.css (passed in as text: the overlay runs in the user's app and carries its own copy) in one <style>.
// Nothing here writes a file or touches the app's code: Real removes the attribute and the <style>, and the frame is
// exactly as it was.
//
// The dial's markup, a radio group with one tab stop (frames.css .v-dial in a frame header; shell.css .v-seg for the
// whole canvas, in an island), keys from fidelityForKey, ⇧F from isFidelityShortcut and nextFidelity:
//   <span class="v-dial" role="radiogroup" aria-label="Fidelity" aria-keyshortcuts="Shift+F">
//     <button type="button" role="radio" aria-checked="true" tabindex="0">Lo-fi</button>
//     <button type="button" role="radio" aria-checked="false" tabindex="-1">Mid</button>
//     <button type="button" role="radio" aria-checked="false" tabindex="-1">Real</button></span>

/** The levels, in the dial's order (left to right) and ⇧F's. */
export const FIDELITIES = /** @type {const} */ (["lo-fi", "mid", "real"]);

/** What the dial says for each level. */
export const FIDELITY_LABELS = /** @type {const} */ ({ "lo-fi": "Lo-fi", mid: "Mid", real: "Real" });

/** The level a frame shows when nobody picked one: the app as it ships. */
export const DEFAULT_FIDELITY = "real";

/** The attribute on the frame's root element that fidelity.css reads; absent at Real. */
export const FIDELITY_ATTRIBUTE = "data-inspa-fidelity";

/** ⇧F, as the app shows it (Tooltip `shortcut`) and as ARIA spells it (`aria-keyshortcuts`). */
export const FIDELITY_SHORTCUT = "⇧F";
export const FIDELITY_ARIA_SHORTCUT = "Shift+F";

/**
 * @param {unknown} value
 * @returns {value is "lo-fi" | "mid" | "real"}
 */
export function isFidelity(value) {
  return typeof value === "string" && /** @type {readonly string[]} */ (FIDELITIES).includes(value);
}

/**
 * The next level for ⇧F: Lo-fi → Mid → Real → Lo-fi. Anything that is not a level counts as Real (so ⇧F goes to Lo-fi).
 * @param {string} level
 */
export function nextFidelity(level) {
  const i = FIDELITIES.indexOf(/** @type {never} */ (level));
  return FIDELITIES[((i < 0 ? FIDELITIES.length - 1 : i) + 1) % FIDELITIES.length];
}

/**
 * The level a frame shows: its own when it has one (the per-frame dial), else the canvas's (the whole-canvas dial), else
 * Real. Unknown values are ignored, so a share link or a canvas.json from a newer inspa never breaks a frame.
 * @param {string | null | undefined} frame
 * @param {string | null | undefined} [canvas]
 */
export function fidelityOf(frame, canvas) {
  if (isFidelity(frame)) return /** @type {"lo-fi" | "mid" | "real"} */ (frame);
  if (isFidelity(canvas)) return /** @type {"lo-fi" | "mid" | "real"} */ (canvas);
  return DEFAULT_FIDELITY;
}

/**
 * Whether a key press is ⇧F: Shift and F with no other modifier, not a key repeat, and not typed into a text field
 * (E14 › SY-1: "Single-letter keys only act when no text field has focus").
 * @param {{ key: string, shiftKey: boolean, metaKey: boolean, ctrlKey: boolean, altKey: boolean, repeat?: boolean, isComposing?: boolean, target?: EventTarget | null }} event
 */
export function isFidelityShortcut(event) {
  if (!event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.isComposing) return false;
  if (event.key !== "F" && event.key !== "f") return false;
  return !isTextField(event.target);
}

/**
 * The dial's own keys, as a radio group (WAI-ARIA APG): → and ↓ pick the next level, ← and ↑ the previous (both wrap),
 * Home Lo-fi, End Real. Returns the level to pick, or null for any other key.
 * @param {string} key
 * @param {string} level
 */
export function fidelityForKey(key, level) {
  const i = Math.max(0, FIDELITIES.indexOf(/** @type {never} */ (fidelityOf(level))));
  const n = FIDELITIES.length;
  if (key === "ArrowRight" || key === "ArrowDown") return FIDELITIES[(i + 1) % n];
  if (key === "ArrowLeft" || key === "ArrowUp") return FIDELITIES[(i + n - 1) % n];
  if (key === "Home") return FIDELITIES[0];
  if (key === "End") return FIDELITIES[n - 1];
  return null;
}

/** @param {EventTarget | null | undefined} target */
function isTextField(target) {
  const el = /** @type {HTMLElement | null | undefined} */ (target);
  if (!el || typeof el.closest !== "function") return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag !== "INPUT") return !!el.closest("[contenteditable]:not([contenteditable='false'])");
  const type = /** @type {HTMLInputElement} */ (el.type || "text").toLowerCase();
  return !["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"].includes(type);
}

/** The <style> applyFidelity keeps the layer in: `data-inspa-fidelity-layer` marks it, so it is found again. */
const LAYER = "data-inspa-fidelity-layer";

/**
 * Draw `doc` at `level`: Lo-fi and Mid set `data-inspa-fidelity` on its root and keep `css` (the text of
 * @inspa/kit/fidelity.css) in one <style> at the end of <head>; Real (or anything that is not a level) removes both, so
 * the document is as the app drew it. Calling it again with the same level changes nothing. Returns the level drawn.
 * @param {Document} doc
 * @param {string} level
 * @param {string} css
 */
export function applyFidelity(doc, level, css) {
  const root = doc.documentElement;
  const want = fidelityOf(level);
  let style = /** @type {HTMLStyleElement | null} */ (doc.querySelector(`style[${LAYER}]`));
  if (want === "real") {
    root.removeAttribute(FIDELITY_ATTRIBUTE);
    style?.remove();
    return want;
  }
  if (!style) {
    style = doc.createElement("style");
    style.setAttribute(LAYER, "");
    (doc.head ?? root).appendChild(style);
  }
  if (style.textContent !== css) style.textContent = css;
  if (root.getAttribute(FIDELITY_ATTRIBUTE) !== want) root.setAttribute(FIDELITY_ATTRIBUTE, want);
  return want;
}
