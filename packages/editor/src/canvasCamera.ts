/**
 * The camera's moving parts on the canvas (master doc › E03 Canvas, SH-2), on top of camera.ts's pure rules: one
 * animation slot for the F flight and the soft bounds' ease back, and the per-person camera saved per project.
 *
 * One slot: a flight and an ease back never run together, and any input stops whichever is running where it is
 * ("Any input stops a flight where it is"). Both write the view store's camera once per frame; the canvas writes that
 * to the DOM outside React. With reduced motion (SY-2, "instant camera") both jump.
 */
import { useEffect } from "react";
import { boundCamera, createFlight, easeCamera, loadCamera, runFlight, saveCamera, type Box, type Camera } from "./camera.js";
import type { ViewStore } from "./view.js";

/** After the last wheel event, how long the canvas waits before it eases back inside the bounds (trackpad momentum). */
export const WHEEL_IDLE_MS = 140;

export interface CameraMotion {
  /** The F flight to `to`, from wherever the camera is now. */
  fly: (to: Camera) => void;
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
  const set = (c: Camera) => view.getState().setCamera(c);
  let stopFlight: (() => void) | null = null;
  let ease = 0;
  let idle: ReturnType<typeof setTimeout> | null = null;

  const stop = () => {
    if (idle) clearTimeout(idle);
    idle = null;
    if (ease) cancelAnimationFrame(ease);
    ease = 0;
    const s = stopFlight;
    stopFlight = null;
    s?.();
  };

  const settle = () => {
    stop();
    const { w, h } = size();
    const from = view.getState().camera;
    const target = boundCamera(from, content(), w, h);
    if (target === from) return;
    if (view.getState().reducedMotion) {
      set(target);
      return;
    }
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      const next = easeCamera(view.getState().camera, target, now - last);
      last = now;
      set(next);
      ease = next === target ? 0 : requestAnimationFrame(tick);
    };
    ease = requestAnimationFrame(tick);
  };

  return {
    fly: (to) => {
      stop();
      const { w, h } = size();
      const flight = createFlight(view.getState().camera, to, w, h, view.getState().reducedMotion);
      onFlying?.(true);
      let done = false;
      let halt: (() => void) | null = null;
      const end = () => {
        if (done) return;
        done = true;
        if (halt && stopFlight === halt) stopFlight = null;
        onFlying?.(false);
      };
      halt = runFlight(flight, set, browserClock, end);
      // A jump (reduced motion) has already ended inside runFlight.
      if (!done) stopFlight = halt;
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
    if (saved && !touched()) view.getState().setCamera(saved);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const save = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (view.getState().placed) saveCamera(project, view.getState().camera);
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
