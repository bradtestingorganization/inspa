/**
 * The fidelity dial inside the app's frame (#447, FR-18): `inspa:fidelity` draws the document at Lo-fi or Mid by setting
 * `data-inspa-fidelity` on its root and keeping the layer's stylesheet in one <style>; Real removes both, so the app is
 * exactly as it shipped. Same as @inspa/kit/fidelity's `applyFidelity` (the overlay carries no kit import).
 */
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";

const ATTRIBUTE = "data-inspa-fidelity";
const LAYER = "data-inspa-fidelity-layer";

export function installFidelity({ doc }: OverlayContext): OverlayFeature {
  const apply = (level: string, css: string) => {
    const root = doc.documentElement;
    let style = doc.querySelector<HTMLStyleElement>(`style[${LAYER}]`);
    if (level !== "lo-fi" && level !== "mid") {
      root.removeAttribute(ATTRIBUTE);
      style?.remove();
      return;
    }
    if (!style) {
      style = doc.createElement("style");
      style.setAttribute(LAYER, "");
      (doc.head ?? root).appendChild(style);
    }
    if (style.textContent !== css) style.textContent = css;
    root.setAttribute(ATTRIBUTE, level);
  };
  return {
    onMessage: { "inspa:fidelity": (data) => apply(data.level, data.css ?? "") },
    dispose: () => apply("real", ""),
  };
}
