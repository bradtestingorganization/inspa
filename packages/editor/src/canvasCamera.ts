/**
 * The camera's moving parts on the canvas (master doc › E03 Canvas, SH-2), on top of camera.ts's pure rules: one
 * animation slot for the F flight and the soft bounds' ease back, and the per-person camera saved per project.
 *
 * One slot: a flight and an ease back never run together, and any input stops whichever is running where it is
 * ("Any input stops a flight where it is"). Both write the view store's camera once per frame; the canvas writes that
 * to the DOM outside React. With reduced motion (SY-2, "instant camera") both jump.
 */
import { springs } from "@inspa/kit/motion";
import { useEffect } from "react";
import {
  boundCamera,
  createCameraSpring,
  createFlight,
  easeCamera,
  fitBox,
  HEADER_LANE,
  ISLANDS_BOTTOM,
  loadCamera,
  runFlight,
  safeArea,
  saveCamera,
  SPRING_CAMERA,
  type Box,
  type Camera,
  type CameraSpring,
  type Chrome,
  type Insets,
} from "./camera.js";
import { PAN_ONLY, type CameraRequest } from "./cameraRequest.js";
import type { ViewStore } from "./view.js";

/** After the last wheel event, how long the canvas waits before it eases back inside the bounds (trackpad momentum). */
export const WHEEL_IDLE_MS = 140;
/** V3-02 MO-CV-4: a released pan's velocity decays by e^(−k·ms) ... */
export const MOMENTUM_K = 0.0045;
/** ... and stops under this many screen px per ms. */
export const MOMENTUM_STOP = 0.02;

export interface CameraMotion {
  /** The F flight to `to`, from wherever the camera is now; `kind` says who asked (CS-1), "focus" by default. */
  fly: (to: Camera, kind?: CameraRequest) => void;
  /**
   * Fit, ⇧2, ⌘0, ⌘± and the zoom buttons (V3-02 MO-CV-1): the camera spring to `to`. A spring already running bends
   * toward the new target keeping its velocity (V3-01 M2); a flight running stops where it is first. `spring` "glide"
   * is the panel's spring, for the pan that follows a panel opening (MO-CV-3).
   * `afterFrame` (#1447, T-MO-08): a new spring writes no camera in its first frame, so its first move lands in the
   * frame after the one that asked for it. A panel's open makes room this way: the open's own frame holds the panel's
   * mount, and a camera write re-renders the canvas (~13 ms on a CI runner), which put History's open over 50 ms.
   * The spring is running all the same (`target`, `stop`, a retarget); a running one is retargeted as before.
   */
  glideTo: (to: Camera, spring?: "camera" | "glide", opts?: { afterFrame?: boolean; kind?: CameraRequest }) => void;
  /** Pans by (dx, dy) screen px on `spring`: from the running spring's target if one runs (MO-CV-3), else from here. */
  panBy: (dx: number, dy: number, spring?: "camera" | "glide", kind?: CameraRequest) => void;
  /** Where the running camera spring is going, or null when none runs. */
  target: () => Camera | null;
  /**
   * V3-02 MO-CV-4: momentum after a pan is let go, at (vx, vy) screen px per ms: the velocity decays exponentially
   * (MOMENTUM_K per ms) and stops under MOMENTUM_STOP; no overscroll bounce (the soft bounds settle after). Any input
   * stops it. Reduced motion: none.
   */
  coast: (vx: number, vy: number) => void;
  /** Eases the camera back inside the soft bounds, if it is past them. */
  settle: () => void;
  /** Calls `settle` once the wheel has been still for WHEEL_IDLE_MS (each call restarts the wait). */
  settleSoon: () => void;
  /** Any input: stops a flight or an ease where it is, and a pending settle. */
  stop: () => void;
  /** True while a flight is running (tests and the canvas's data-flying). */
  flying: () => boolean;
}

const browserClock = {
  now: () => performance.now(),
  frame: (cb: () => void) => requestAnimationFrame(cb),
  cancel: (id: number) => cancelAnimationFrame(id),
};

/**
 * The canvas's motion slot. `size` is the window (the canvas element's size), `content` the box the soft bounds hold
 * the camera to (every frame and its header), or null when there is nothing on the canvas. `onFlying` hears a flight
 * start and end (the canvas marks itself while one runs).
 */
export function createCameraMotion(
  view: ViewStore,
  size: () => { w: number; h: number },
  content: () => Box | null,
  onFlying?: (flying: boolean) => void,
): CameraMotion {
  const set = (c: Camera, kind: CameraRequest) => view.getState().setCamera(c, kind);
  let stopFlight: (() => void) | null = null;
  let ease = 0;
  let idle: ReturnType<typeof setTimeout> | null = null;
  // The camera spring (MO-CV-1, MO-CV-3): one at a time, retargeted in place.
  // `request`: who asked for the running spring (CS-1); a retarget takes the new request's kind.
  let spring: { s: CameraSpring; kind: "camera" | "glide"; request: CameraRequest; raf: number } | null = null;

  const stopSpring = () => {
    const s = spring;
    spring = null;
    if (!s) return;
    cancelAnimationFrame(s.raf);
    onFlying?.(false);
  };

  const stop = () => {
    if (idle) clearTimeout(idle);
    idle = null;
    if (ease) cancelAnimationFrame(ease);
    ease = 0;
    stopSpring();
    const s = stopFlight;
    stopFlight = null;
    s?.();
  };

  const glideTo = (to: Camera, kind: "camera" | "glide" = "camera", opts?: { afterFrame?: boolean; kind?: CameraRequest }) => {
    // Unnamed, the glide spring is a panel's room (MO-CV-3) and the camera spring is a fit (MO-CV-1).
    const request: CameraRequest = opts?.kind ?? (kind === "glide" ? "panel" : "fit");
    // A flight or an ease back stops where it is; a spring already running is retargeted, keeping its velocity.
    if (idle) clearTimeout(idle);
    idle = null;
    if (ease) cancelAnimationFrame(ease);
    ease = 0;
    if (stopFlight) {
      const s = stopFlight;
      stopFlight = null;
      s();
    }
    const { w, h } = size();
    if (spring && spring.kind === kind) {
      spring.s.retarget(to);
      // A pan-only request (a panel, the chrome) bending a fit or a flight's spring is not who asked for its zoom: the
      // running request keeps the label, so the trace never shows a pan-only kind zooming (CS-1).
      if (!(PAN_ONLY.has(request) && !PAN_ONLY.has(spring.request))) spring.request = request;
      return;
    }
    stopSpring();
    const s = createCameraSpring(view.getState().camera, w, h, view.getState().reducedMotion, kind === "glide" ? springs.glide : SPRING_CAMERA);
    s.retarget(to);
    if (s.done()) {
      set(s.camera(), request);
      return;
    }
    const slot = { s, kind, request, raf: 0 };
    spring = slot;
    onFlying?.(true);
    let last = performance.now();
    let wait = opts?.afterFrame === true;
    const tick = () => {
      if (spring !== slot) return;
      const now = performance.now();
      if (wait) {
        wait = false;
        last = now;
        slot.raf = requestAnimationFrame(tick);
        return;
      }
      const c = s.step(now - last);
      last = now;
      set(c, slot.request);
      if (s.done()) {
        spring = null;
        onFlying?.(false);
        return;
      }
      slot.raf = requestAnimationFrame(tick);
    };
    slot.raf = requestAnimationFrame(tick);
  };

  const settle = () => {
    stop();
    const { w, h } = size();
    const from = view.getState().camera;
    const target = boundCamera(from, content(), w, h);
    if (target === from) return;
    if (view.getState().reducedMotion) {
      set(target, "bounds");
      return;
    }
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      const next = easeCamera(view.getState().camera, target, now - last);
      last = now;
      set(next, "bounds");
      ease = next === target ? 0 : requestAnimationFrame(tick);
    };
    ease = requestAnimationFrame(tick);
  };

  return {
    fly: (to, kind = "focus") => {
      stop();
      const { w, h } = size();
      const from = view.getState().camera;
      const flight = createFlight(from, to, w, h, view.getState().reducedMotion);
      onFlying?.(true);
      let done = false;
      let halt: (() => void) | null = null;
      const end = () => {
        if (done) return;
        done = true;
        if (halt && stopFlight === halt) {
          stopFlight = null;
        }
        onFlying?.(false);
      };
      halt = runFlight(flight, (c) => set(c, kind), browserClock, end);
      // A jump (reduced motion) has already ended inside runFlight.
      if (!done) {
        stopFlight = halt;
      }
    },
    glideTo,
    panBy: (dx, dy, kind = "camera", request) => {
      const base = spring && spring.kind === kind ? spring.s.target() : view.getState().camera;
      glideTo({ ...base, x: base.x + dx, y: base.y + dy }, kind, request ? { kind: request } : undefined);
    },
    target: () => spring?.s.target() ?? null,
    coast: (vx, vy) => {
      stop();
      if (view.getState().reducedMotion || Math.hypot(vx, vy) < MOMENTUM_STOP) return settle();
      let v = { x: vx, y: vy };
      let last = performance.now();
      const tick = () => {
        const now = performance.now();
        const dt = Math.min(64, now - last);
        last = now;
        const c = view.getState().camera;
        set({ ...c, x: c.x + v.x * dt, y: c.y + v.y * dt }, "momentum");
        const k = Math.exp(-MOMENTUM_K * dt);
        v = { x: v.x * k, y: v.y * k };
        if (Math.hypot(v.x, v.y) < MOMENTUM_STOP) {
          ease = 0;
          settle();
          return;
        }
        ease = requestAnimationFrame(tick);
      };
      ease = requestAnimationFrame(tick);
    },
    settle,
    settleSoon: () => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => {
        idle = null;
        settle();
      }, WHEEL_IDLE_MS);
    },
    stop,
    flying: () => stopFlight !== null,
  };
}

// ---- The safe area on the page (V3-02 › Anatomy, "Safe area": computed in camera.ts, read here from the chrome) ----

/** `el`'s layout box in page px, before any transform (a panel mid-morph is measured where it will settle). */
function layoutRect(el: HTMLElement): { left: number; top: number; width: number; height: number } {
  let left = 0;
  let top = 0;
  let n: HTMLElement | null = el;
  while (n) {
    left += n.offsetLeft;
    top += n.offsetTop;
    n = n.offsetParent as HTMLElement | null;
  }
  return { left, top, width: el.offsetWidth, height: el.offsetHeight };
}

const opening = (el: Element | null) => {
  const s = (el as HTMLElement | null)?.dataset.state;
  return s === "open" || s === "opening";
};

/**
 * The open chrome over `canvas`, in the canvas's own px: the side island's right edge (the rail, plus the panel while
 * it is open or opening), the inspector's left edge when it is open or opening (liquid's data-state, never its box: a
 * closed inspector keeps its box), the tool bar's top, and the lowest top edge of the chrome along the top.
 */
export function readChrome(canvas: HTMLElement): Chrome {
  const doc = canvas.ownerDocument;
  const c = canvas.getBoundingClientRect();
  const vw = canvas.clientWidth;
  const vh = canvas.clientHeight;
  const visible = (el: HTMLElement | null): el is HTMLElement => !!el && el.offsetWidth > 0 && !el.closest("[data-hidden]");
  // The side island (V3-06): the rail column, and the panel beside it while the island is open or opening (its
  // data-state; the panel is laid out at full width and revealed by a clip, so its layout box is where it settles).
  let right = 0;
  const side = doc.querySelector<HTMLElement>('[data-testid="editor-side"]');
  const rail = doc.querySelector<HTMLElement>('[data-testid="editor-rail"]');
  const col = rail?.querySelector<HTMLElement>(".v-railcol") ?? rail;
  if (visible(rail) && col) right = layoutRect(col).left + col.offsetWidth - c.left;
  const panel = doc.querySelector<HTMLElement>('[data-testid="editor-panel"]');
  const panelOpen = !!panel && (side ? opening(side) : opening(panel));
  if (visible(rail) && panel && panelOpen) {
    const r = layoutRect(panel);
    right = Math.max(right, r.left + r.width - c.left);
  }
  const insp = doc.querySelector<HTMLElement>('[data-testid="editor-inspector"]');
  const inspOpen = !!insp && opening(insp) && insp.offsetWidth > 0;
  const inspLeft = inspOpen ? layoutRect(insp).left - c.left : vw;
  let toolsTop = vh;
  const tools = doc.querySelector<HTMLElement>('[data-testid="editor-tools"]');
  if (visible(tools)) toolsTop = tools.getBoundingClientRect().top - c.top;
  let top = ISLANDS_BOTTOM;
  for (const el of doc.querySelectorAll<HTMLElement>('.ed-isl, [data-testid="editor-pages-bar"]')) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    // Only the chrome along the top (the bottom islands are the composer stack's row).
    if (r.top - c.top < vh / 3 && r.left - c.left < vw && r.right > c.left) top = Math.max(top, r.bottom - c.top);
  }
  return { vw, vh, left: { open: panelOpen, right }, inspector: { open: inspOpen, left: inspLeft }, composerTop: toolsTop, top };
}

/** The safe area over `canvas` now: camera.ts's safeArea of what readChrome sees. */
export function canvasSafeArea(canvas: HTMLElement): Insets {
  return safeArea(readChrome(canvas));
}

/** The bar of the open page ends here (64 + 44), and the page has 24 px clear under it. */
const OPEN_PAGE_TOP = 132;
/** Room for the tool bar and one bar over it (Your edits, the drawing tools), so the page stays put as they come and go. */
const OPEN_PAGE_BOTTOM = 136;

/** The camera for a page open alone: as large as the free canvas allows, at most 100%, in the middle of it. */
export function openPageCamera(canvas: HTMLElement, page: Box): Camera {
  const safe = canvasSafeArea(canvas);
  return fitBox(page, canvas.clientWidth, canvas.clientHeight, { ...safe, top: OPEN_PAGE_TOP, bottom: Math.max(safe.bottom, OPEN_PAGE_BOTTOM) });
}

/** The room the first open's fit has for the pages (fitFrames), before the canvas has any; null with no canvas laid out. */
export function canvasFreeArea(): { w: number; h: number } | null {
  const canvas = document.querySelector<HTMLElement>('[data-testid="editor-canvas"]');
  if (!canvas?.clientWidth) return null;
  const s = canvasSafeArea(canvas);
  return { w: canvas.clientWidth - s.left - s.right, h: canvas.clientHeight - s.top - s.bottom - HEADER_LANE };
}

/** The parts of WebKit's GestureEvent a pinch reads (not in lib.dom: only Safari and WKWebView send it). */
interface PinchEvent extends Event {
  scale?: number;
  clientX?: number;
  clientY?: number;
}

export interface PinchTarget {
  /** Zooms by `factor` about this point, in client px. */
  zoomBy: (factor: number, clientX: number, clientY: number) => void;
  /** A pinch starting or changing is input: stops a flight or an ease where it is. */
  stop: () => void;
  /** Eases back inside the soft bounds a moment after the pinch ends (never during one). */
  settleSoon: () => void;
}

export interface Pinch {
  /** True between gesturestart and gestureend: the canvas then ignores ⌘-wheel zoom, so no pinch zooms twice. */
  active: () => boolean;
  detach: () => void;
}

const finite = (n: number | undefined): n is number => typeof n === "number" && Number.isFinite(n);

/**
 * A trackpad pinch in WebKit (SH-2, "Pinch, ⌘ scroll: zooms about the pointer"; the desktop app is Tauri, which is
 * WebKit on macOS). Chromium and Firefox send a pinch as a ⌘-wheel, which the canvas already zooms; WebKit sends
 * gesturestart / gesturechange / gestureend instead, with `scale` counted from the start of the pinch (1 at the
 * start), so each change zooms by its ratio to the one before: direct, no easing. Every gesture event is
 * preventDefaulted so WebKit never magnifies the page. The anchor is the event's pointer, else the last pointer seen
 * over the canvas, else its centre.
 */
export function listenPinch(el: HTMLElement, target: PinchTarget): Pinch {
  let last = 1;
  let on = false;
  let pointer: { x: number; y: number } | null = null;
  const at = (e: PinchEvent) => {
    if (finite(e.clientX) && finite(e.clientY)) return { x: e.clientX, y: e.clientY };
    if (pointer) return pointer;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const onStart = (e: PinchEvent) => {
    e.preventDefault();
    target.stop();
    on = true;
    last = finite(e.scale) && e.scale > 0 ? e.scale : 1;
  };
  const onChange = (e: PinchEvent) => {
    e.preventDefault();
    const scale = e.scale;
    if (!finite(scale) || scale <= 0) return;
    // Every change is input: it stops an ease back (or a flight) where it is. The soft bounds wait for gestureend,
    // so fingers held still mid-pinch never start an ease the next change would fight ("Direct, no easing").
    target.stop();
    if (!on) {
      // A change with no start seen (it began before the canvas listened): the pinch starts here.
      on = true;
      last = scale;
      return;
    }
    const factor = scale / last;
    last = scale;
    if (factor === 1) return;
    const p = at(e);
    target.zoomBy(factor, p.x, p.y);
  };
  const onEnd = (e: PinchEvent) => {
    e.preventDefault();
    if (!on) return;
    on = false;
    last = 1;
    target.settleSoon();
  };
  const onPointer = (e: PointerEvent) => {
    pointer = { x: e.clientX, y: e.clientY };
  };
  const onBlur = () => {
    on = false;
    last = 1;
  };
  el.addEventListener("gesturestart", onStart, { passive: false });
  el.addEventListener("gesturechange", onChange, { passive: false });
  el.addEventListener("gestureend", onEnd, { passive: false });
  el.addEventListener("pointermove", onPointer);
  window.addEventListener("blur", onBlur);
  return {
    active: () => on,
    detach: () => {
      el.removeEventListener("gesturestart", onStart);
      el.removeEventListener("gesturechange", onChange);
      el.removeEventListener("gestureend", onEnd);
      el.removeEventListener("pointermove", onPointer);
      window.removeEventListener("blur", onBlur);
    },
  };
}

/** How long the camera must be still before it is saved (a pan writes it on every frame). */
export const SAVE_IDLE_MS = 250;

/**
 * The person's camera for `project` (SH-2 "Restore"): restored when the project is known and the person has not
 * moved the camera yet (a fit on the frames' arrival is not the person's), and saved in this browser's storage
 * whenever it comes to rest, and when the page goes away. Never in the shared canvas document.
 *
 * `touched` says whether the person has moved the camera since the editor opened.
 */
export function useCameraMemory(view: ViewStore, project: string | null, touched: () => boolean) {
  useEffect(() => {
    if (!project) return;
    const saved = loadCamera(project);
    if (saved && !touched()) view.getState().setCamera(saved, "restore");
    let timer: ReturnType<typeof setTimeout> | null = null;
    const save = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      // A page open alone is not where the canvas was: opening the project again would show one page, cut off.
      const { placed, camera, focusedFrame } = view.getState();
      if (placed && !focusedFrame) saveCamera(project, camera);
    };
    let last = view.getState().camera;
    const off = view.subscribe((s) => {
      if (s.camera === last) return;
      last = s.camera;
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, SAVE_IDLE_MS);
    });
    window.addEventListener("pagehide", save);
    return () => {
      off();
      window.removeEventListener("pagehide", save);
      if (timer) save();
    };
  }, [view, project, touched]);
}
