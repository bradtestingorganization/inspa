/**
 * The agent's glint (Ink v8, change list I4): while the agent works on an element, a faint band of spark-2 at 9%
 * (never pink, never the accent) sweeps across it, as in the prototype, so the designer sees what it is touching without the selection
 * outline. `inspa:glint` with `src: null` clears it. The wash is a box in the overlay's layer: the app's DOM is untouched.
 */
import { OVERLAY_ATTRIBUTE } from "../constants.js";
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";

/** The spark's cyan (--ip-spark-2) at 9%: the overlay lives in the user's app, so the colour is fixed here. */
export const GLINT_FILL = "rgba(8, 145, 178, 0.09)";
/** The prototype's glint: a soft band of that cyan sweeping across the element, 1.5s, over and over. */
export const GLINT_BAND = `linear-gradient(100deg, transparent 42%, ${GLINT_FILL} 50%, transparent 58%) 0 0 / 300% 100%`;

export function installGlint(ctx: OverlayContext): OverlayFeature {
  const { doc, layer, schedule } = ctx;
  const box = doc.createElement("div");
  box.setAttribute(OVERLAY_ATTRIBUTE, "glint");
  Object.assign(box.style, { position: "fixed", display: "none", pointerEvents: "none", background: GLINT_BAND, borderRadius: "2px" });
  layer.append(box);
  const still = () => {
    try {
      return !doc.defaultView?.matchMedia || doc.defaultView.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return true;
    }
  };
  let sweep: Animation | undefined;
  let src: string | null = null;
  const find = (): Element | null => {
    if (!src) return null;
    const [file, line] = src.split(":");
    for (const el of doc.querySelectorAll("[data-inspa-src]")) {
      const at = el.getAttribute("data-inspa-src") ?? "";
      if (at === src || (line !== undefined && at.startsWith(`${file}:${line}:`))) return el;
    }
    return null;
  };
  return {
    onMessage: {
      "inspa:glint": (data) => {
        src = typeof data.src === "string" && data.src ? data.src : null;
        sweep?.cancel();
        sweep = undefined;
        // Still for reduced motion: then the band rests in the middle of the element.
        if (src && !still() && typeof box.animate === "function") {
          sweep = box.animate([{ backgroundPosition: "100% 0" }, { backgroundPosition: "-50% 0" }], { duration: 1500, iterations: Infinity, easing: "linear" });
        } else if (src) box.style.backgroundPosition = "50% 0";
        schedule();
      },
    },
    render() {
      const el = find();
      const r = el?.getBoundingClientRect();
      if (!r || (!r.width && !r.height)) {
        box.style.display = "none";
        return;
      }
      Object.assign(box.style, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    },
    dispose() {
      sweep?.cancel();
      box.remove();
    },
  };
}
