/**
 * The feel of dragging a Library card onto the canvas (master doc › E08 PN-5, docs/polish.md "Drag to reorder"): the
 * card lifts into a live ghost that follows the pointer 1:1 (transform only, written on requestAnimationFrame), grows
 * to the component's size over the canvas, and lights the target: the screen under the pointer is outlined and the
 * others dim, the container is outlined, and a bar (stack) or a marker (free layout) shows exactly where it lands.
 * Near the canvas edge the camera pans. A drop settles the ghost into place; a cancel flies it back to its card; with
 * reduced motion both are instant (the outline stays, nothing flies). The geometry is libraryDrag.ts's (tested); this
 * file is the DOM, so it is checked in a browser.
 */
import type { Frame } from "../doc.js";
import { iframeOf } from "../layers/LayersPanel.js";
import type { BoxTree } from "../overlay/hit.js";
import { autoPanVelocity, boxTreeOf, frameAt, landingPoint, spotFrom, toScreen, type DropSpot } from "./libraryDrag.js";

type Camera = { x: number; y: number; zoom: number };

export interface GhostHost {
  canvas: HTMLElement;
  frames: () => readonly Frame[];
  camera: () => Camera;
  setCamera: (c: Camera) => void;
  reduced: () => boolean;
}

export interface Ghost {
  /** The pointer moved (client px); `free` is a surface that takes the drop itself (a blank draft): not invalid. */
  move: (x: number, y: number, free?: boolean, onCanvas?: boolean) => void;
  /** Whether a drop here would land: a live screen is under the pointer. */
  valid: (x: number, y: number) => boolean;
  /** Where it would land now, as the overlay shows it (null before the screen has answered). */
  spot: () => DropSpot | null;
  /** The drop: the ghost settles at `to` (client px; default the lit spot) and goes. Returns the point it settled at. */
  land: (to?: { x: number; y: number }) => void;
  /** The drag ended: when it did not land, the ghost flies back to its card. */
  end: () => void;
}

const SPRING = "cubic-bezier(.34,1.4,.64,1)"; // pick spring, as a curve: a short overshoot and settle
const OUT = "cubic-bezier(.2,.8,.2,1)";
const LIFT = 1.03;

const div = (cls: string, parent: HTMLElement) => {
  const e = document.createElement("div");
  e.className = cls;
  parent.appendChild(e);
  return e;
};

/** Hides the browser's own drag image: the ghost is ours. */
export function hideNativeDragImage(e: DragEvent): void {
  e.dataTransfer?.setDragImage(document.createElement("canvas"), 0, 0);
}

export function startGhost(host: GhostHost, card: HTMLElement, at: { x: number; y: number }): Ghost {
  const r0 = card.getBoundingClientRect();
  const w = r0.width;
  const h = r0.height;
  const ox = at.x - r0.left;
  const oy = at.y - r0.top;
  const canvasRect = host.canvas.getBoundingClientRect();
  const reduced = host.reduced();

  const ghost = document.createElement("div");
  ghost.className = "ed-lg";
  ghost.style.width = `${w}px`;
  ghost.style.height = `${h}px`;
  const inner = div("ed-lg-in", ghost);
  inner.style.transformOrigin = `${ox}px ${oy}px`;
  const clone = card.cloneNode(true) as HTMLElement;
  clone.removeAttribute("data-testid");
  clone.removeAttribute("draggable");
  clone.setAttribute("tabindex", "-1");
  clone.setAttribute("aria-hidden", "true");
  clone.querySelector(".ed-lib-info")?.remove();
  inner.appendChild(clone);
  const lay = document.createElement("div");
  lay.className = "ed-ld";
  lay.setAttribute("aria-hidden", "true");
  const boxEl = div("ed-ld-box", lay);
  const lineEl = div("ed-ld-line", lay);
  const markEl = div("ed-ld-mark", lay);
  document.body.append(lay, ghost);
  card.setAttribute("data-dragging", "");
  host.canvas.setAttribute("data-lib-drag", "");

  let px = at.x;
  let py = at.y;
  let free = false;
  let on = true;
  let cur: DropSpot | null = null;
  let over: HTMLElement | null = null;
  let invalid = false;
  let scale = LIFT;
  let done = false;
  let raf = 0;
  let last = performance.now();
  const trees = new Map<string, BoxTree | "pending">();

  const inCanvas = () => on && px >= canvasRect.left && px < canvasRect.right && py >= canvasRect.top && py < canvasRect.bottom;
  // A screen takes the drop only while it is live (far out it is a snapshot tile, with no page to ask).
  const liveAt = (x: number, y: number) => {
    const h = inCanvas() ? frameAt(host.frames(), host.camera(), canvasRect, x, y) : null;
    return h && iframeOf(h.frame.id) ? h : null;
  };
  const place = (x: number, y: number) => `translate3d(${x - ox}px, ${y - oy}px, 0)`;
  const setScale = (s: number) => {
    if (s === scale) return;
    scale = s;
    inner.style.transform = `scale(${s})`;
  };
  const lit = (el: HTMLElement | null) => {
    if (el === over) return;
    over?.removeAttribute("data-lib-over");
    over = el;
    over?.setAttribute("data-lib-over", "");
  };
  const frameEl = (id: string) => host.canvas.querySelector<HTMLElement>(`[data-frame="${CSS.escape(id)}"]`);

  const tick = (now: number) => {
    raf = 0;
    if (done) return;
    const dt = Math.min(64, now - last);
    last = now;
    ghost.style.transform = place(px, py);
    let cam = host.camera();
    if (inCanvas()) {
      const v = autoPanVelocity({ x: px, y: py }, canvasRect);
      if (v.vx || v.vy) {
        cam = { ...cam, x: cam.x + (v.vx * dt) / 1000, y: cam.y + (v.vy * dt) / 1000 };
        host.setCamera(cam);
      }
    }
    const hit = liveAt(px, py);
    let spot: DropSpot | null = null;
    if (hit) {
      lit(frameEl(hit.frame.id));
      const t = trees.get(hit.frame.id);
      if (t === undefined) {
        trees.set(hit.frame.id, "pending");
        // A frame that didn't answer is asked again (it may be loading).
        void boxTreeOf(hit.frame).then((tree) => (tree ? trees.set(hit.frame.id, tree) : trees.delete(hit.frame.id)));
      } else if (t !== "pending") spot = spotFrom(t, hit.frame.id, hit.x, hit.y);
      if (spot) {
        const f = hit.frame;
        const put = (el: HTMLElement, r: { x: number; y: number; w: number; h: number }) => {
          const p = toScreen(f, cam, canvasRect, r.x, r.y);
          el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
          el.style.width = `${r.w * cam.zoom}px`;
          el.style.height = `${r.h * cam.zoom}px`;
        };
        put(boxEl, spot.container);
        if (spot.line) {
          put(lineEl, { ...spot.line, w: spot.line.w, h: spot.line.h });
          lineEl.style.height = `${Math.max(2, spot.line.h * cam.zoom)}px`;
          lineEl.style.width = `${Math.max(2, spot.line.w * cam.zoom)}px`;
        }
        if (spot.marker) {
          const p = toScreen(f, cam, canvasRect, spot.marker.x, spot.marker.y);
          markEl.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
        }
      }
    } else lit(null);
    cur = spot;
    boxEl.toggleAttribute("data-on", !!spot);
    lineEl.toggleAttribute("data-on", !!spot?.line);
    markEl.toggleAttribute("data-on", !!spot?.marker);
    // Over the canvas the ghost grows toward the component's size; off it, it is the lifted card.
    setScale(hit ? Math.max(LIFT, Math.min(1.8, 200 / w, 1.6 * cam.zoom)) : LIFT);
    const bad = inCanvas() && !hit && !free;
    if (bad !== invalid) {
      invalid = bad;
      ghost.toggleAttribute("data-invalid", bad);
      if (bad && !reduced)
        inner.animate([{ translate: "0" }, { translate: "-5px" }, { translate: "5px" }, { translate: "-3px" }, { translate: "0" }], {
          duration: 180,
          easing: OUT,
        });
    }
    raf = requestAnimationFrame(tick);
  };

  const clear = () => {
    done = true;
    if (raf) cancelAnimationFrame(raf);
    lit(null);
    lay.remove();
    host.canvas.removeAttribute("data-lib-drag");
    card.removeAttribute("data-dragging");
  };
  const remove = () => ghost.remove();

  // Lift: the card rises and the ghost is what the pointer holds.
  ghost.style.transform = place(px, py);
  inner.style.transform = `scale(${LIFT})`;
  raf = requestAnimationFrame(tick);

  return {
    move(x, y, f = false, c = true) {
      on = c;
      px = x;
      py = y;
      free = f;
    },
    valid: (x, y) => !!liveAt(x, y),
    spot: () => cur,
    land(to) {
      if (done) return;
      const fr = cur && liveAt(px, py)?.frame;
      const dest = to ?? (cur && fr ? toScreen(fr, host.camera(), canvasRect, landingPoint(cur).x, landingPoint(cur).y) : { x: px, y: py });
      clear();
      if (reduced) return remove();
      const a = ghost.animate([{ transform: place(px, py) }, { transform: place(dest.x, dest.y) }], { duration: 200, easing: SPRING, fill: "forwards" });
      inner.animate(
        [
          { transform: `scale(${scale})`, opacity: 1 },
          { transform: `scale(${scale * 0.8})`, opacity: 0 },
        ],
        { duration: 200, easing: OUT, fill: "forwards" },
      );
      a.onfinish = remove;
    },
    end() {
      if (done) return;
      clear();
      const back = card.getBoundingClientRect();
      if (reduced || !card.isConnected) return remove();
      // Cancel: back to the card it came from (it lands at the card's own corner, at its own size).
      const a = ghost.animate([{ transform: place(px, py) }, { transform: `translate3d(${back.left}px, ${back.top}px, 0)` }], {
        duration: 220,
        easing: OUT,
        fill: "forwards",
      });
      inner.animate([{ transform: `scale(${scale})` }, { transform: "scale(1)" }], { duration: 220, easing: OUT, fill: "forwards" });
      a.onfinish = remove;
    },
  };
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * The new layer's selection outline pulses once: once the frame has taken the insert (HMR), find the element at `src`
 * on its boxes and draw a ring over it that blooms and fades. Reduced motion: the ring just shows, then goes.
 */
export async function pulseInserted(host: GhostHost, frame: Frame, src: string): Promise<void> {
  for (let i = 0; i < 14; i++) {
    await wait(150);
    const tree = await boxTreeOf(frame);
    const n = tree?.nodes.find((m) => m.box.src === src);
    if (!n) continue;
    const rect = host.canvas.getBoundingClientRect();
    const p = toScreen(frame, host.camera(), rect, n.box.x, n.box.y);
    const z = host.camera().zoom;
    const ring = document.createElement("div");
    ring.className = "ed-lg-pulse";
    ring.style.cssText = `transform: translate3d(${p.x}px, ${p.y}px, 0); width: ${n.box.width * z}px; height: ${n.box.height * z}px`;
    document.body.appendChild(ring);
    const a = host.reduced()
      ? null
      : ring.animate(
          [
            { opacity: 1, scale: "1" },
            { opacity: 1, scale: "1.04", offset: 0.3 },
            { opacity: 0, scale: "1" },
          ],
          { duration: 640, easing: OUT },
        );
    if (a) a.onfinish = () => ring.remove();
    else setTimeout(() => ring.remove(), 600);
    return;
  }
}

/** The centre of an iframe on screen, where a keyboard insert settles. */
export function frameCentre(id: string): { x: number; y: number } | null {
  const r = iframeOf(id)?.getBoundingClientRect();
  return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
}
