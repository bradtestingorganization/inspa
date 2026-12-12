/**
 * Level of detail (master doc › E03 Canvas, SH-3): how much of each frame the canvas draws. Real apps are the budget,
 * and everything else is a picture of the last load:
 *
 * | Zoom          | A frame shows                                                         | Live frames |
 * | ------------- | --------------------------------------------------------------------- | ----------- |
 * | below 15%     | a white block with the screen's name                                  | 0           |
 * | 15 to 40%     | its snapshot tile from the last load (a block while it has none)      | 0           |
 * | 40% and up    | the live app, for frames inside the camera plus one screen of margin  | 8 at most   |
 * | focused (F)   | the focused screen live, the screens it links to preloaded            | 1 + 4 warm  |
 *
 * "One screen of margin" is read as one frame: a frame is in reach when it is within its own width (and height) of
 * the camera's edge. Over the budget, the frames nearest the window's centre win. A live frame that leaves the camera
 * keeps running KEEP_ALIVE_MS before it drops back, so panning back is instant; frames in the camera always beat kept
 * ones for the budget, and nothing is kept below 40%.
 *
 * Pure and DOM-free: `planDetail` is a function of the camera, the window, the frames and when each frame was last
 * wanted live. The canvas runs it from its camera subscription (detail.ts), never from a React render.
 */
import type { Camera } from "./doc.js";

/** What a frame shows: a named white block, its snapshot tile, or the live app. */
export type Detail = "block" | "snapshot" | "live";

/** Below this zoom frames are blocks. */
export const BLOCK_BELOW = 0.15;
/** From this zoom up the frames in reach are live. */
export const LIVE_FROM = 0.4;
/** The live-frame budget (SY-6: 60 fps with 40 frames on the canvas and 8 live). */
export const MAX_LIVE = 8;
/** How many screens a focused screen links to are kept warm (preloaded live). */
export const MAX_WARM = 4;
/** How long a live frame that left the camera keeps running, in ms. */
export const KEEP_ALIVE_MS = 10_000;
/** A frame going live with nothing to show yet gets a skeleton only after this long, in ms. */
export const SKELETON_MS = 300;
/** A snapshot becomes live with a crossfade this long, in ms (linear; kept with reduced motion, SY-2). */
export const CROSSFADE_MS = 120;

/** A frame changing tier (V3-02 MO-CV-6): the new tier mounts under the old, which fades out over CROSSFADE_MS. */
export interface TierChange {
  from: Detail;
  to: Detail;
  crossfadeMs: number;
}

/** The crossfade for a frame going from `from` to `to`, or null when its tier did not change. */
export function tierChange(from: Detail, to: Detail): TierChange | null {
  return from === to ? null : { from, to, crossfadeMs: CROSSFADE_MS };
}

/** The tier a zoom asks for, before the budget, the camera and the snapshots have their say. */
export function zoomTier(zoom: number): Detail {
  if (zoom < BLOCK_BELOW) return "block";
  if (zoom < LIVE_FROM) return "snapshot";
  return "live";
}

/** A frame as the policy sees it, in canvas px. */
export interface LodFrame {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** It can run: it has an app to load (not a draft, and a src). */
  runnable: boolean;
  /** It has a snapshot tile to show. */
  snapshot: boolean;
  /** A draft: no app behind it; its own sheet stands for its snapshot. */
  draft?: boolean;
}

export interface LodInput {
  /** In flow order (the tie-break when two frames are as near the centre). */
  frames: readonly LodFrame[];
  /** Flow arrows: what a focused screen links to. */
  arrows?: readonly { from: string; to: string }[];
  camera: Camera;
  /** The window, in screen px. */
  vw: number;
  vh: number;
  /** The focused screen (F), or null. */
  focused?: string | null;
  /** When each frame was last live and wanted (in reach, or focused or warm), in ms on the same clock as `now`. */
  seen?: ReadonlyMap<string, number>;
  now?: number;
}

export interface LodPlan {
  /** Every frame's detail. */
  detail: Map<string, Detail>;
  /** The frames live because they are wanted now (not only kept alive): the caller stamps them `seen` = now. */
  wanted: string[];
  /** The frames live only because they were seen less than KEEP_ALIVE_MS ago. */
  kept: string[];
  /** When this plan changes by itself (the first kept frame's time runs out), or null. */
  wakeAt: number | null;
}

/** The screens a focused screen links to, the ones it goes to first, then the ones that come to it; at most MAX_WARM. */
export function warmFrames(focused: string, arrows: readonly { from: string; to: string }[], runnable: (id: string) => boolean): string[] {
  const out: string[] = [];
  const add = (id: string) => {
    if (id !== focused && runnable(id) && !out.includes(id) && out.length < MAX_WARM) out.push(id);
  };
  for (const a of arrows) if (a.from === focused) add(a.to);
  for (const a of arrows) if (a.to === focused) add(a.from);
  return out;
}

/** The canvas box the camera shows in a `vw` × `vh` window. */
export function cameraRect(cam: Camera, vw: number, vh: number) {
  return { x0: -cam.x / cam.zoom, y0: -cam.y / cam.zoom, x1: (vw - cam.x) / cam.zoom, y1: (vh - cam.y) / cam.zoom };
}

/** Whether `f` is inside the camera plus one screen of margin (its own size on each side). */
export function inReach(f: { x: number; y: number; w: number; h: number }, rect: ReturnType<typeof cameraRect>): boolean {
  return f.x + f.w + f.w > rect.x0 && f.x - f.w < rect.x1 && f.y + f.h + f.h > rect.y0 && f.y - f.h < rect.y1;
}

export function planDetail(input: LodInput): LodPlan {
  const { frames, camera, vw, vh } = input;
  const arrows = input.arrows ?? [];
  const seen = input.seen ?? new Map<string, number>();
  const now = input.now ?? 0;
  const tier = zoomTier(camera.zoom);
  const byId = new Map(frames.map((f) => [f.id, f]));
  const runnable = (id: string) => !!byId.get(id)?.runnable;

  // Who wants to be live, most wanted first: the focused screen and its warm links, then (at 40% and up) the frames in
  // reach, nearest the window's centre first.
  const wanted: string[] = [];
  const focused = input.focused && runnable(input.focused) ? input.focused : null;
  if (focused) wanted.push(focused, ...warmFrames(focused, arrows, runnable));
  if (tier === "live") {
    const rect = cameraRect(camera, vw, vh);
    const cx = (rect.x0 + rect.x1) / 2;
    const cy = (rect.y0 + rect.y1) / 2;
    const near = frames
      .map((f, i) => ({ f, i, d: Math.hypot(f.x + f.w / 2 - cx, f.y + f.h / 2 - cy) }))
      .filter(({ f }) => f.runnable && !wanted.includes(f.id) && inReach(f, rect))
      .sort((a, b) => a.d - b.d || a.i - b.i);
    for (const { f } of near) wanted.push(f.id);
  }
  const live = wanted.slice(0, MAX_LIVE);

  // Then the ones that left less than KEEP_ALIVE_MS ago, the most recent first, in what is left of the budget.
  const kept: string[] = [];
  if (tier === "live") {
    const recent = frames
      .filter((f) => f.runnable && !live.includes(f.id) && seen.has(f.id) && now - seen.get(f.id)! < KEEP_ALIVE_MS)
      .sort((a, b) => seen.get(b.id)! - seen.get(a.id)!);
    for (const f of recent) {
      if (live.length + kept.length >= MAX_LIVE) break;
      kept.push(f.id);
    }
  }

  const detail = new Map<string, Detail>();
  const on = new Set([...live, ...kept]);
  for (const f of frames) {
    if (on.has(f.id)) detail.set(f.id, "live");
    else if (tier !== "block" && (f.snapshot || f.draft)) detail.set(f.id, "snapshot");
    else detail.set(f.id, "block");
  }
  let wakeAt: number | null = null;
  for (const id of kept) {
    const t = seen.get(id)! + KEEP_ALIVE_MS;
    if (wakeAt === null || t < wakeAt) wakeAt = t;
  }
  return { detail, wanted: live, kept, wakeAt };
}

/**
 * Whether a frame going live shows a skeleton `elapsed` ms after it started loading: only when there is no snapshot
 * to hold the frame meanwhile, only until the app has loaded, and only from SKELETON_MS on (a fast load shows none).
 */
export function showSkeleton(elapsed: number, loaded: boolean, snapshot: boolean): boolean {
  return !loaded && !snapshot && elapsed >= SKELETON_MS;
}

/**
 * Whether a frame at the snapshot tier shows the skeleton (SH-3, SH-6): its tile was asked for but has not loaded
 * (`pending`: the engine is still rendering it, or it is not kept yet), and SKELETON_MS have passed, so a quick tile
 * shows none; or the tile has just loaded over a skeleton and is crossfading in (`fading`, CROSSFADE_MS). Never a bare
 * white box while the first picture is on its way.
 */
export function showSnapshotSkeleton(elapsed: number, pending: boolean, fading: boolean): boolean {
  return (pending && elapsed >= SKELETON_MS) || fading;
}
