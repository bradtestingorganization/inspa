/**
 * The rail's camera moves (E08 PN-2, PN-3): a row's click and double-click fly the camera to a frame on camera.ts's
 * flight (spring.camera, 240 to 340 ms), and a panel opening over the selection eases it clear (220 ms, in-out).
 * Best effort and on the view store's camera only, so it needs nothing from the canvas: any other change to the
 * camera (a wheel, a drag, a key, the canvas's own flight) stops the move where it is, and the next move replaces the
 * last. Reduced motion jumps (SY-2: instant camera).
 */
import { createFlight, runFlight, type Camera, type FlightClock } from "../camera.js";
import type { CameraRequest } from "../cameraRequest.js";
import type { ViewStore } from "../view.js";
import { shiftFlight } from "./geometry.js";

export interface PanelCamera {
  /** The F flight to `to`. */
  fly: (to: Camera) => void;
  /** The straight ease to `to` (clear of a panel). */
  shift: (to: Camera) => void;
  stop: () => void;
}

const browserClock: FlightClock = {
  now: () => performance.now(),
  frame: (cb) => requestAnimationFrame(cb),
  cancel: (id) => cancelAnimationFrame(id),
};

export function createPanelCamera(view: ViewStore, size: () => { w: number; h: number }, clock: FlightClock = browserClock): PanelCamera {
  let halt: (() => void) | null = null;
  let writing = false;
  let off: (() => void) | null = null;

  const stop = () => {
    const h = halt;
    halt = null;
    off?.();
    off = null;
    h?.();
  };

  const play = (flight: ReturnType<typeof createFlight>, kind: CameraRequest) => {
    stop();
    const apply = (c: Camera) => {
      writing = true;
      try {
        view.getState().setCamera(c, kind);
      } finally {
        writing = false;
      }
    };
    let ended = false;
    const end = () => {
      ended = true;
      halt = null;
      off?.();
      off = null;
    };
    // Anything else that moves the camera is input: the move stops where it is.
    off = view.subscribe((s, prev) => {
      if (!writing && s.camera !== prev.camera) stop();
    });
    const h = runFlight(flight, apply, clock, end);
    if (!ended) halt = h;
  };

  return {
    fly: (to) => {
      const { w, h } = size();
      const s = view.getState();
      play(createFlight(s.camera, to, w, h, s.reducedMotion), "focus");
    },
    shift: (to) => {
      const s = view.getState();
      // Room for the panel is a pan; when the pages no longer fit beside it, it is their fit.
      play(shiftFlight(s.camera, to, s.reducedMotion), to.zoom === s.camera.zoom ? "panel" : "fit");
    },
    stop,
  };
}
