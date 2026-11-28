/**
 * The overlay's own stylesheets in the user's app (#63): the canvas kit (./kit-css.ts) and the motion sheet.
 *
 * Where the browser has constructable stylesheets, each is a `CSSStyleSheet` adopted by the app's document. A CSP
 * whose `style-src` lacks 'unsafe-inline' (or carries a nonce the overlay cannot know, e.g. Vite's `html.cspNonce`)
 * blocks a `<style>` element, but never an adopted sheet; without the kit the selection and hover would not draw at
 * all. Elsewhere, or when the engine refuses the text, the sheet is a `<style>` element for the layer, as before.
 */
import { OVERLAY_ATTRIBUTE } from "./constants.js";

export interface OverlaySheet {
  /** True when the sheet is adopted by the document; false when it is the `<style>` in `node`. */
  readonly adopted: boolean;
  /** The fallback `<style>` element, for the caller to put in the overlay's layer; null when adopted. */
  readonly node: HTMLStyleElement | null;
  /** Adopt the sheet again if the app replaced `document.adoptedStyleSheets` (a no-op for the `<style>`, or once removed). */
  ensure(): void;
  /** Take the sheet out of the document. */
  remove(): void;
}

/** Which overlay sheet an adopted `CSSStyleSheet` is (its `kind`), for tests and debugging. */
const kinds = new WeakMap<CSSStyleSheet, string>();
export function sheetKind(sheet: CSSStyleSheet): string | undefined {
  return kinds.get(sheet);
}

/** `css` as the overlay sheet `kind` (`data-inspa-overlay="<kind>"` on the fallback `<style>`). */
export function createSheet(win: Window, doc: Document, kind: string, css: string): OverlaySheet {
  const Sheet = (win as unknown as { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet;
  let sheet: CSSStyleSheet | null = null;
  if (typeof Sheet === "function" && Array.isArray(doc.adoptedStyleSheets) && typeof Sheet.prototype.replaceSync === "function") {
    try {
      sheet = new Sheet();
      sheet.replaceSync(css);
    } catch {
      sheet = null;
    }
  }
  if (sheet) {
    const own = sheet;
    kinds.set(own, kind);
    // Once removed, never adopted again: a render the destroyed overlay had scheduled must not bring it back.
    let removed = false;
    const ensure = () => {
      if (removed) return;
      const list = doc.adoptedStyleSheets;
      if (!list.includes(own)) doc.adoptedStyleSheets = [...list, own];
    };
    ensure();
    return {
      adopted: true,
      node: null,
      ensure,
      remove() {
        removed = true;
        doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter((s) => s !== own);
      },
    };
  }
  const style = doc.createElement("style");
  style.setAttribute(OVERLAY_ATTRIBUTE, kind);
  style.textContent = css;
  return {
    adopted: false,
    node: style,
    ensure() {},
    remove() {
      style.remove();
    },
  };
}
