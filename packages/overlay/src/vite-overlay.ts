/**
 * The dev server's own error screen inside a frame (FR-8, SF-6; #1763). When the build breaks, Vite draws `<vite-error-overlay>`
 * (its stack, file:// links and the "server.hmr.overlay" hint) over the page. In a frame of the editor that is not
 * what the person should see: the editor dims every frame and one banner explains the error (E04 › FR-8 "Build
 * broken"). So once the editor said `inspa:hello`, a style rule hides the element in this page, wherever and however
 * often Vite adds it again (it makes a new one per error). The page opened on its own, outside the editor, keeps
 * Vite's overlay. Next draws its error screen and its corner button in `<nextjs-portal>`, over the page, which is still
 * whole under it while the code can't be read: hidden the same way. Webpack's is an iframe, by its id.
 */
const STYLE_ATTR = "data-inspa-vite-overlay";

/** The rule that hides Vite's, Next's (custom elements on the page, their content in their shadow roots) and webpack's. */
export const HIDE_DEV_OVERLAY_CSS = "vite-error-overlay,nextjs-portal,#webpack-dev-server-client-overlay{display:none!important}";

/** Add the rule that hides the dev server's error screen to `doc`, once. */
export function hideDevErrorOverlay(doc: Document = document): void {
  if (doc.querySelector(`style[${STYLE_ATTR}]`)) return;
  const style = doc.createElement("style");
  style.setAttribute(STYLE_ATTR, "");
  style.textContent = HIDE_DEV_OVERLAY_CSS;
  (doc.head ?? doc.documentElement).appendChild(style);
}
