/**
 * The landed wash (#510, #63): `inspa:landed` draws the kit's `.k-landed` (a step landed) or `.k-undone` (Undo / Redo)
 * box on the element at `src`, once, and takes it away when its animation ends (or after the settle time under
 * reduced motion, where the kit keeps the wash still).
 */
import type { OverlayContext } from "../context.js";
import type { OverlayFeature } from "../features.js";

const SETTLE_MS = 700;

export function installLanded(ctx: OverlayContext): OverlayFeature {
  const { doc, layer } = ctx;
  const boxes = new Set<HTMLElement>();
  const drop = (box: HTMLElement) => {
    box.remove();
    boxes.delete(box);
  };
  return {
    onMessage: {
      "inspa:landed": (data) => {
        const el = Array.from(doc.querySelectorAll("[data-inspa-src]")).find((e) => e.getAttribute("data-inspa-src") === data.src);
        if (!el) return;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        const box = doc.createElement("div");
        box.className = data.kind === "undone" ? "k-undone" : "k-landed";
        box.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;`;
        box.addEventListener("animationend", () => drop(box));
        layer.appendChild(box);
        boxes.add(box);
        setTimeout(() => drop(box), SETTLE_MS);
      },
    },
    dispose: () => boxes.forEach(drop),
  };
}
