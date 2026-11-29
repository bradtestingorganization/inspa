// @inspa/kit/surface (#769): the canvas's look at every zoom, the script side of surface.css. The zoom bands of the
// master doc's E03 board (SH-1 grid, SH-3 level of detail), the first-open fly-in (SH-6) and Arrange by flow's FLIP
// (E05 FR-15) on spring.camera. The editor owns the camera; these only write classes, attributes and custom
// properties, and only when a band changes.
import { flipTo, prefersReducedMotion, spring } from "./motion.js";

/**
 * The bands a zoom falls in: the dot grid (20 canvas px at 50% and above, 40 from 25% to 50%, none below 25%) and the
 * frame look (block below 15%, tile from 15 to 40%, live at 40% and up).
 * @param {number} zoom the camera's scale, 1 = 100%
 * @returns {{ grid: "20" | "40" | "off", lod: "block" | "tile" | "live" }}
 */
export function zoomBands(zoom) {
  const grid = zoom >= 0.5 ? "20" : zoom >= 0.25 ? "40" : "off";
  const lod = zoom < 0.15 ? "block" : zoom < 0.4 ? "tile" : "live";
  return { grid, lod };
}

/**
 * Point a .k-surface at the camera: --k-zoom and the pan every call, data-grid and data-lod only when a band changes
 * (so a zoom frame restyles two custom properties and nothing else).
 * @param {HTMLElement} surface
 * @param {{ zoom: number, x?: number, y?: number }} camera x, y: the canvas origin in the surface's screen px
 */
export function setCamera(surface, camera) {
  const { grid, lod } = zoomBands(camera.zoom);
  surface.style.setProperty("--k-zoom", String(camera.zoom));
  surface.style.setProperty("--k-pan-x", `${camera.x ?? 0}px`);
  surface.style.setProperty("--k-pan-y", `${camera.y ?? 0}px`);
  if (surface.dataset.grid !== grid) surface.dataset.grid = grid;
  if (surface.dataset.lod !== lod) surface.dataset.lod = lod;
}

/**
 * SH-6 first open: the screens fly in one by one in the order given (rise 8 px and fade, 220 ms, 40 ms apart).
 * Sets --k-i and .k-fly-in on each; surface.css does the rest (nothing moves under reduced motion).
 * @param {Iterable<HTMLElement>} frames
 * @param {number} [first] the index of the first of these, when screens arrive in batches
 */
export function flyIn(frames, first = 0) {
  let i = first;
  for (const el of frames) {
    el.style.setProperty("--k-i", String(i++));
    el.classList.add("k-fly-in");
  }
}

/**
 * FR-15 Arrange by flow: measure every frame, let `place` move them (write their new left/top), then FLIP each from
 * where it was on spring.camera. Interruptible: arrange again mid-flight and each frame starts from wherever it is
 * on screen. Under reduced motion nothing travels: each frame that moved crossfades in at its new place
 * (.k-arranging, removed when it ends).
 * @param {Iterable<HTMLElement>} frames
 * @param {() => void} place
 * @returns {Animation[]} the running moves
 */
export function arrange(frames, place) {
  const list = [...frames];
  const before = list.map((el) => el.getBoundingClientRect());
  place();
  const win = list[0]?.ownerDocument?.defaultView ?? undefined;
  if (prefersReducedMotion(win)) {
    list.forEach((el, i) => {
      const to = el.getBoundingClientRect();
      const from = before[i];
      if (!from || (Math.abs(to.left - from.left) < 0.5 && Math.abs(to.top - from.top) < 0.5)) return;
      el.classList.remove("k-arranging");
      void el.offsetWidth;
      el.classList.add("k-arranging");
      el.addEventListener("animationend", () => el.classList.remove("k-arranging"), { once: true });
    });
    return [];
  }
  /** @type {Animation[]} */
  const moves = [];
  list.forEach((el, i) => {
    const move = flipTo(el, /** @type {DOMRect} */ (before[i]), { spring: spring.camera });
    if (move) moves.push(move);
  });
  return moves;
}
