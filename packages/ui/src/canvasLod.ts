/**
 * The classic canvas's level of detail (master doc › E03 SH-3), on the editor's own rules (@inspa/editor/pure):
 * below 15% a frame is a named block, from 15 to 40% its snapshot, from 40% up the live app, for the frames inside the
 * camera plus one screen of margin, nearest the middle first, at most 8 at once. A frame that leaves the camera keeps
 * running 10 s, so panning back is instant. The focused screen and the ones it links to are live whatever the zoom.
 */
import { planDetail, zoomTier, type Detail } from "@inspa/editor/pure";
import type { Camera, Screen } from "./canvasModel.js";

export interface CanvasLod {
  /** Screens whose frame runs now. */
  live: ReadonlySet<string>;
  /** Below 15%: no picture either, a named block. */
  block: boolean;
  /** When the plan changes by itself (a kept frame's time runs out), in ms by `now`'s clock; null = never. */
  wakeAt: number | null;
  /** The screens wanted live right now (not only kept alive): stamp them `seen`. */
  wanted: string[];
  tier: Detail;
}

export function planCanvasLod(input: {
  screens: readonly Screen[];
  arrows: readonly { from: string; to: string }[];
  camera: Camera;
  vw: number;
  vh: number;
  /** The screen that is focused or being flown into. */
  focused: string | null;
  /** A screen has an app to run (a page URL and a branch that is up). */
  runnable: (s: Screen) => boolean;
  seen: ReadonlyMap<string, number>;
  now: number;
}): CanvasLod {
  const { screens, camera } = input;
  const tier = zoomTier(camera.zoom);
  // No size yet (before layout, or no layout at all): nothing to cull by, so every screen with an app runs, as before.
  if (input.vw <= 0 || input.vh <= 0) {
    return { live: new Set(screens.filter(input.runnable).map((s) => s.id)), block: false, wakeAt: null, wanted: [], tier: "live" };
  }
  const plan = planDetail({
    frames: screens.map((s) => ({ id: s.id, x: s.x, y: s.y, w: s.w, h: s.h, runnable: input.runnable(s), snapshot: true })),
    arrows: input.arrows,
    camera,
    vw: input.vw,
    vh: input.vh,
    focused: input.focused,
    seen: input.seen,
    now: input.now,
  });
  return { live: new Set([...plan.wanted, ...plan.kept]), block: tier === "block", wakeAt: plan.wakeAt, wanted: plan.wanted, tier };
}
