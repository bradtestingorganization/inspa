/**
 * The send gesture (master doc › V3-08 Composer, MO-CM-10; T-CM-04): your words gather into one drop of ink and fly to
 * the thing you selected, landing as a ring as the agent's aura breathes in.
 *
 * - (b) A `composer-flight` element copies the text's box; its clip-path rounds to a 26 px circle (snap) while the real
 *   text fades out.
 * - (c) It flies to the target's centre: x on the glide spring, y on the soft one, along a curve through a peak above
 *   both ends, so the path arcs up and over; it shrinks to 0.7.
 * - (d) At arrival it sinks (scale → 0, 80 ms) and one ring ripples out (scale 0.4 → 1.6, opacity 0.5 → 0, 420 ms
 *   --ease-out), then both are removed.
 * - The target is re-read every frame (the camera may move), so the drop always lands on it; off the canvas it flies to
 *   the nearest edge and fades.
 * - Reduced motion: no drop and no ring (`flightPath` is null).
 *
 * `flightPath` and `dropAt` are pure; `flyDrop` drives the element on requestAnimationFrame.
 */
import { dur, ease, springAt, springs } from "@inspa/kit/motion";

export interface Pt {
  x: number;
  y: number;
}
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface FlightPath {
  start: Pt;
  end: Pt;
  /** The curve's control point: above both ends. */
  peak: Pt;
  /** The target was off the canvas: the drop ends on its nearest edge, and fades. */
  offscreen: boolean;
}

const centre = (b: Box): Pt => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });

/** The drop's path from the text's box to the target's, or null under reduced motion. */
export function flightPath(from: Box, to: Box, reduced: boolean, canvas: Box): FlightPath | null {
  if (reduced) return null;
  const start = centre(from);
  const c = centre(to);
  const x = Math.min(canvas.left + canvas.width, Math.max(canvas.left, c.x));
  const y = Math.min(canvas.top + canvas.height, Math.max(canvas.top, c.y));
  const offscreen = x !== c.x || y !== c.y;
  const end = { x, y };
  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  // Up and over: the control point sits above the higher end by a quarter of the distance (at least 40 px).
  const peak = { x: (start.x + end.x) / 2, y: Math.min(start.y, end.y) - Math.max(40, dist / 4) };
  return { start, end, peak, offscreen };
}

/** Where the drop is when x has gone `px` of the way (its spring) and y `py` (its own spring): a quadratic curve in y. */
export function dropAt(p: FlightPath, px: number, py: number): Pt {
  const x = p.start.x + (p.end.x - p.start.x) * px;
  const q = py;
  const y = (1 - q) * (1 - q) * p.start.y + 2 * (1 - q) * q * p.peak.y + q * q * p.end.y;
  return { x, y };
}

/** MO-CM-10's beats, in ms from ↵. */
export const GATHER_MS = 160;
export const FLY_FROM_MS = 120;
export const SINK_MS = 80;
export const RIPPLE_MS = 420;
/** The drop at rest and in the air. */
const DROP = 26;

const exitCurve = (t: number) => t * t * t;
const outCurve = (t: number) => 1 - (1 - t) * (1 - t) * (1 - t);
void ease;

/**
 * Flies one drop from `text` (the words' box on screen) to the target that `target()` reads each frame (null: it is
 * gone, so the drop ends where it is). Resolves when the drop and its ring are removed. Does nothing (resolves at once)
 * when `reduced`.
 */
export function flyDrop(opts: {
  host: HTMLElement;
  text: Box;
  target: () => Box | null;
  canvas: () => Box;
  reduced: boolean;
  onLand?: () => void;
}): Promise<void> {
  const { host, text, target, canvas, reduced, onLand } = opts;
  const first = target();
  if (reduced || !first || !flightPath(text, first, reduced, canvas())) return Promise.resolve();
  const drop = document.createElement("div");
  drop.className = "ed-flight";
  drop.dataset.testid = "composer-flight";
  drop.setAttribute("data-testid", "composer-flight");
  drop.setAttribute("aria-hidden", "true");
  drop.dataset.motion = "glide";
  Object.assign(drop.style, { left: `${text.left}px`, top: `${text.top}px`, width: `${text.width}px`, height: `${text.height}px` });
  host.appendChild(drop);
  const t0 = performance.now();
  const flyMs = Math.max(dur.glide, dur.soft);
  return new Promise((resolve) => {
    let landed = false;
    let ring: HTMLElement | null = null;
    let landAt = 0;
    let at: Pt = centre(text);
    const tick = (now: number) => {
      const t = now - t0;
      // (b) gather: the box's clip rounds into a 26 px circle about its centre.
      const g = Math.min(1, springAt(springs.snap, t));
      const insetX = Math.max(0, ((text.width - DROP) / 2) * g);
      const insetY = Math.max(0, ((text.height - DROP) / 2) * g);
      drop.style.clipPath = `inset(${insetY.toFixed(2)}px ${insetX.toFixed(2)}px round ${(13 * g).toFixed(2)}px)`;
      if (!landed) {
        const tf = t - FLY_FROM_MS;
        if (tf > 0) {
          const box = target() ?? { left: at.x, top: at.y, width: 0, height: 0 };
          const path = flightPath(text, box, false, canvas())!;
          const px = Math.min(1, springAt(springs.glide, tf));
          const py = Math.min(1, springAt(springs.soft, tf));
          at = dropAt(path, px, py);
          const c = centre(text);
          const k = 1 - 0.3 * Math.min(1, tf / flyMs);
          drop.style.transform = `translate(${(at.x - c.x).toFixed(2)}px, ${(at.y - c.y).toFixed(2)}px) scale(${k.toFixed(3)})`;
          if (path.offscreen) drop.style.opacity = String(Math.max(0, 1 - tf / flyMs).toFixed(3));
          if (tf >= flyMs || (px > 0.995 && py > 0.995)) {
            landed = true;
            landAt = now;
            onLand?.();
            if (!path.offscreen) {
              ring = document.createElement("div");
              ring.className = "ed-flight-ring";
              ring.setAttribute("aria-hidden", "true");
              Object.assign(ring.style, { left: `${at.x - 20}px`, top: `${at.y - 20}px` });
              host.appendChild(ring);
            }
          }
        }
      } else {
        const ts = now - landAt;
        const c = centre(text);
        const s = Math.max(0, 0.7 * (1 - exitCurve(Math.min(1, ts / SINK_MS))));
        drop.style.transform = `translate(${(at.x - c.x).toFixed(2)}px, ${(at.y - c.y).toFixed(2)}px) scale(${s.toFixed(3)})`;
        if (ring) {
          const r = outCurve(Math.min(1, ts / RIPPLE_MS));
          ring.style.transform = `scale(${(0.4 + 1.2 * r).toFixed(3)})`;
          ring.style.opacity = String((0.5 * (1 - r)).toFixed(3));
        }
        if (ts >= RIPPLE_MS) {
          drop.remove();
          ring?.remove();
          resolve();
          return;
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
