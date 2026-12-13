/**
 * Vite's own error overlay inside a frame (FR-8, SF-6; #1763). When the build breaks, Vite draws `<vite-error-overlay>`
 * (its stack, file:// links and the "server.hmr.overlay" hint) over the page. In a frame of the editor that is not
 * what the person should see: the editor dims every frame and one banner explains the error (E04 › FR-8 "Build
 * broken"). So once the editor said `inspa:hello`, a style rule hides the element in this page, wherever and however
 * often Vite adds it again (it makes a new one per error). The page opened on its own, outside the editor, keeps
 * Vite's overlay.
 */
const STYLE_ATTR = "data-inspa-vite-overlay";

/** The rule that hides Vite's error overlay (a custom element on the page, its content in its shadow root). */
export const HIDE_VITE_OVERLAY_CSS = "vite-error-overlay{display:none!important}";

/** Add the rule that hides Vite's error overlay to `doc`, once. */
export function hideViteErrorOverlay(doc: Document = document): void {
  if (doc.querySelector(`style[${STYLE_ATTR}]`)) return;
  const style = doc.createElement("style");
  style.setAttribute(STYLE_ATTR, "");
  style.textContent = HIDE_VITE_OVERLAY_CSS;
  (doc.head ?? doc.documentElement).appendChild(style);
}
