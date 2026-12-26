/**
 * The feel of dragging a component onto a page (master doc › E08 PN-5): the component itself, drawn live and
 * see-through, leaves its tile and follows the pointer, as big over the canvas as it will be on the page. The page under
 * it is outlined and the others dim, the container is outlined, and a bar (stack) or a marker (free layout) shows
 * exactly where it lands. Near the canvas edge the camera pans. A drop settles it into place; a cancel flies it back to
 * its tile; with reduced motion both are instant. The geometry is libraryDrag.ts's (tested); this file is the DOM, so
 * it is checked in a browser.
 */
import type { Frame } from "../doc.js";
import type { BoxTree } from "../overlay/hit.js";
import { dur, ease, springLinear, springs } from "@inspa/kit/motion";

import { autoPanVelocity, boxTreeOf, followStep, frameAt, landingPoint, spotFrom, toScreen, type DropSpot } from "./libraryDrag.js";

const SNAP = springLinear(springs.snap);
const GLIDE = springLinear(springs.glide);

type Camera = { x: number; y: number; zoom: number };
type Point = { x: number; y: number };

export interface GhostHost {
  canvas: HTMLElement;
  frames: () => readonly Frame[];
  camera: () => Camera;
  setCamera: (c: Camera) => void;
  reduced: () => boolean;
  /** It is held over this page, or over none: a page far out is only a picture until it is asked for. */
  hold: (frameId: string | null) => void;
}

export interface Ghost {
  /** The pointer moved (client px); `free` is a surface that takes the drop itself (a drawn frame): not invalid. */
  move: (x: number, y: number, free?: boolean, onCanvas?: boolean) => void;
  /** Where it would land now, as the overlay shows it (null before the page has answered). */
  spot: () => DropSpot | null;
  /** The drop: the ghost settles at `to` (client px; default the lit spot) and goes. */
  land: (to?: Point) => void;
  /** It did not land: the ghost flies back to where it came from. */
  end: () => void;
}

const OUT = ease.out;
/** A page passed over on the way to another one is not loaded for it. */
const HOLD_MS = 120;
/** A page that hasn't answered is asked again after this long. */
const ASK_AGAIN_MS = 250;
/** Far out, a part at its true size would be a speck. */
const SMALLEST = 36;

const div = (cls: string, parent: HTMLElement) => {
  const e = document.createElement("div");
  e.className = cls;
  parent.appendChild(e);
  return e;
};

/** `el` is the ghost (AssetsPanel.tsx draws the component in it), and `source` the tile it leaves. */
export function startGhost(host: GhostHost, el: HTMLElement, source: HTMLElement, at: Point): Ghost {
  const inner = el.firstElementChild as HTMLElement;
  for (const a of [...el.getAnimations(), ...inner.getAnimations()]) a.cancel();
  const canvasRect = host.canvas.getBoundingClientRect();
  const reduced = host.reduced();
  /** The middle of the tile's picture, and how much smaller than itself the part is drawn there. */
  const home = () => {
    const r = (source.querySelector(".ed-pv") ?? source).getBoundingClientRect();
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      scale: Math.min(1, (r.width - 22) / (el.offsetWidth || 1), (r.height - 22) / (el.offsetHeight || 1)),
    };
  };
  const from = home();

  const lay = document.createElement("div");
  lay.className = "ed-ld";
  lay.setAttribute("aria-hidden", "true");
  const boxEl = div("ed-ld-box", lay);
  const lineEl = div("ed-ld-line", lay);
  document.body.append(lay);
  source.setAttribute("data-dragging", "");
  host.canvas.setAttribute("data-lib-drag", "");

  let px = at.x;
  let py = at.y;
  // Where the ghost is drawn: it leaves its tile and follows (px, py) on the snap spring.
  let follow = { x: from.x, y: from.y, vx: 0, vy: 0 };
  let free = false;
  let on = false;
  let cur: DropSpot | null = null;
  let over: HTMLElement | null = null;
  let invalid = false;
  let scale = 0;
  let done = false;
  let raf = 0;
  let last = performance.now();
  /** The camera pans at the edges, but not on the way in over one. */
  let inside = false;
  let held: { id: string | null; since: number; told: boolean } = { id: null, since: 0, told: true };
  const trees = new Map<string, BoxTree | "pending">();

  const inCanvas = () => on && px >= canvasRect.left && px < canvasRect.right && py >= canvasRect.top && py < canvasRect.bottom;
  const pageAt = () => (inCanvas() && !free ? frameAt(host.frames(), host.camera(), canvasRect, px, py) : null);
  const place = (p: Point) => `translate3d(${p.x}px, ${p.y}px, 0)`;
  const sized = (s: number) => `translate(-50%, -50%) scale(${s})`;
  const setScale = (s: number) => {
    if (Math.abs(s - scale) < 0.001) return;
    scale = s;
    inner.style.transform = sized(s);
  };
  const lit = (next: HTMLElement | null) => {
    if (next === over) return;
    over?.removeAttribute("data-lib-over");
    over?.removeAttribute("data-lib-waiting");
    over = next;
    over?.setAttribute("data-lib-over", "");
  };
  const frameEl = (id: string) => host.canvas.querySelector<HTMLElement>(`[data-frame="${CSS.escape(id)}"]`);

  const tick = (now: number) => {
    raf = 0;
    if (done) return;
    const dt = Math.min(64, now - last);
    last = now;
    follow = reduced ? { x: px, y: py, vx: 0, vy: 0 } : followStep(follow, { x: px, y: py }, dt / 1000);
    el.style.transform = place(follow);
    let cam = host.camera();
    if (inCanvas()) {
      const v = autoPanVelocity({ x: px, y: py }, canvasRect);
      if (!v.vx && !v.vy) inside = true;
      else if (inside) {
        cam = { ...cam, x: cam.x + (v.vx * dt) / 1000, y: cam.y + (v.vy * dt) / 1000 };
        host.setCamera(cam);
      }
    }
    const hit = pageAt();
    const id = hit?.frame.id ?? null;
    if (id !== held.id) held = { id, since: now, told: false };
    if (!held.told && now - held.since >= HOLD_MS) {
      held.told = true;
      host.hold(id);
    }
    let spot: DropSpot | null = null;
    if (hit) {
      lit(frameEl(hit.frame.id));
      const t = trees.get(hit.frame.id);
      if (t === undefined) {
        trees.set(hit.frame.id, "pending");
        void boxTreeOf(hit.frame).then((tree) =>
          tree?.nodes.length ? trees.set(hit.frame.id, tree) : setTimeout(() => trees.delete(hit.frame.id), ASK_AGAIN_MS),
        );
      } else if (t !== "pending") spot = spotFrom(t, hit.frame.id, hit.x, hit.y);
      if (spot) {
        const f = hit.frame;
        const put = (e: HTMLElement, r: { x: number; y: number; w: number; h: number }, least = 0) => {
          // A page can be longer than what shows of it.
          const [x, y] = [Math.max(0, r.x), Math.max(0, r.y)];
          e.style.transform = place(toScreen(f, cam, canvasRect, x, y));
          e.style.width = `${Math.max(least, (Math.min(f.w, r.x + r.w) - x) * cam.zoom)}px`;
          e.style.height = `${Math.max(least, (Math.min(f.h, r.y + r.h) - y) * cam.zoom)}px`;
        };
        put(boxEl, spot.container);
        if (spot.line) {
          put(lineEl, spot.line, 2);
          lineEl.dataset.label = spot.beside ?? "";
        }
      }
    } else lit(null);
    cur = spot;
    boxEl.toggleAttribute("data-on", !!spot);
    lineEl.toggleAttribute("data-on", !!spot?.line);
    // The page takes a while to say what is there: it is only lit until then.
    if (over) over.toggleAttribute("data-lib-waiting", !spot);
    setScale(inCanvas() ? Math.max(cam.zoom, Math.min(1, SMALLEST / Math.max(el.offsetWidth, el.offsetHeight, 1))) : from.scale);
    const bad = inCanvas() && !hit && !free;
    if (bad !== invalid) {
      invalid = bad;
      el.toggleAttribute("data-invalid", bad);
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
    source.removeAttribute("data-dragging");
  };
  const hide = () => {
    el.removeAttribute("data-on");
    el.removeAttribute("data-invalid");
  };
  /** Glides to `to` at the size `s`, fading at the end of it. */
  const leave = (to: Point, s: number, duration: number, easing: string) => {
    clear();
    if (reduced) return hide();
    const a = el.animate([{ transform: place(follow) }, { transform: place(to) }], { duration, easing, fill: "forwards" });
    inner.animate(
      [
        { transform: sized(scale), opacity: 1 },
        { transform: sized(s), opacity: 1, offset: 0.7 },
        { transform: sized(s), opacity: 0 },
      ],
      { duration, easing: "linear", fill: "forwards" },
    );
    a.onfinish = hide;
  };

  el.style.transform = place(follow);
  setScale(from.scale);
  el.setAttribute("data-on", "");
  raf = requestAnimationFrame(tick);

  return {
    move(x, y, f = false, c = true) {
      on = c;
      px = x;
      py = y;
      free = f;
    },
    spot: () => cur,
    land(to) {
      if (done) return;
      const page = cur && host.frames().find((f) => f.id === cur!.frameId);
      const p = cur && landingPoint(cur);
      // MO-LS-11: it settles where the page will draw the real one.
      leave(to ?? (page && p ? toScreen(page, host.camera(), canvasRect, p.x, p.y) : { x: px, y: py }), scale, dur.glide, GLIDE);
    },
    end() {
      if (done) return;
      if (!source.isConnected) {
        clear();
        return hide();
      }
      const back = home();
      leave(back, back.scale, dur.snap, SNAP);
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
