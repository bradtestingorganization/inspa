/**
 * The "missing" rule for a screen's states (#1375, used by the flow report too, #1379): a state
 * that renders the same as Live has no design of its own. Two cached screenshots (./CanvasShot.tsx,
 * `GET /api/canvas/shot`) are compared pixel by pixel; under `MISSING_THRESHOLD` of the pixels
 * differing, the state is "missing".
 *
 * The rule (`diffRatio`, `isMissingState`, `verdictOf`) is pure and unit-tested; reading the
 * pixels needs a browser (`loadPixels`), so a comparison that can't be made (no screenshot
 * browser, a failed shot) is "unknown", never "missing".
 */
import { useEffect, useState } from "react";
import { type CanvasShotQuery, SHOT_BOOT } from "./CanvasShot.js";
import { type Screen, screenRoute, stateRoute } from "./canvasModel.js";
import type { DataStates } from "./protocol.js";

/** A pixel differs when any colour channel is further apart than this (0–255): hides antialiasing noise. */
export const PIXEL_TOLERANCE = 12;
/** Under this share of differing pixels, two renders count as the same picture. */
export const MISSING_THRESHOLD = 0.002;
/** Shots are compared at this width (the height follows): enough to see a changed line of text. */
export const COMPARE_WIDTH = 640;

export interface Pixels {
  width: number;
  height: number;
  /** RGBA, 4 bytes a pixel. */
  data: ArrayLike<number>;
}

/** The share of pixels (0–1) that differ between two pictures; 1 when their sizes differ. */
export function diffRatio(a: Pixels, b: Pixels, tolerance = PIXEL_TOLERANCE): number {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) return 1;
  const n = a.width * a.height;
  if (!n) return 0;
  let differ = 0;
  for (let i = 0; i < n * 4; i += 4) {
    if (
      Math.abs(a.data[i]! - b.data[i]!) > tolerance ||
      Math.abs(a.data[i + 1]! - b.data[i + 1]!) > tolerance ||
      Math.abs(a.data[i + 2]! - b.data[i + 2]!) > tolerance
    )
      differ++;
  }
  return differ / n;
}

/** The rule: a state whose render differs from Live by less than the threshold is missing. */
export const isMissingState = (ratio: number, threshold = MISSING_THRESHOLD): boolean => ratio < threshold;

/** `checking` until both shots are compared; `unknown` when they can't be. */
export type StateVerdict = "checking" | "shown" | "missing" | "unknown";

export function verdictOf(live: Pixels | null, state: Pixels | null): Exclude<StateVerdict, "checking"> {
  if (!live || !state) return "unknown";
  return isMissingState(diffRatio(live, state)) ? "missing" : "shown";
}

/** Read an image's pixels at `COMPARE_WIDTH`; null when it can't be loaded or read (not a browser, a failed shot). */
export async function loadPixels(url: string): Promise<Pixels | null> {
  try {
    if (typeof fetch !== "function" || typeof createImageBitmap !== "function") return null;
    const res = await fetch(url);
    if (!res.ok) return null;
    const bitmap = await createImageBitmap(await res.blob());
    const width = Math.min(COMPARE_WIDTH, bitmap.width);
    const height = Math.max(1, Math.round((bitmap.height * width) / Math.max(1, bitmap.width)));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();
    return { width, height, data: ctx.getImageData(0, 0, width, height).data };
  } catch {
    return null;
  }
}

const pixelCache = new Map<string, Promise<Pixels | null>>();
const verdictCache = new Map<string, Promise<Exclude<StateVerdict, "checking">>>();
const MAX_CACHED = 200;
function remember<V>(cache: Map<string, V>, key: string, make: () => V): V {
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const v = make();
  cache.set(key, v);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
  return v;
}

/**
 * Compare a state's shot with the Live one. Results are kept by URL (a shot's URL changes when
 * the app hot-reloads, so an edit checks again). `load` is injected in tests.
 */
export function checkState(liveUrl: string, stateUrl: string, load: (url: string) => Promise<Pixels | null> = loadPixels): Promise<Exclude<StateVerdict, "checking">> {
  // The same URL: the state is not known to this app (yet), so there is nothing to compare.
  if (liveUrl === stateUrl) return Promise.resolve("unknown");
  const pixels = (url: string) => (load === loadPixels ? remember(pixelCache, url, () => load(url)) : load(url));
  const run = async () => verdictOf(await pixels(liveUrl), await pixels(stateUrl));
  return load === loadPixels ? remember(verdictCache, `${liveUrl}\n${stateUrl}`, run) : run();
}

/** For tests: forget every cached comparison. */
export function resetStateChecks(): void {
  pixelCache.clear();
  verdictCache.clear();
}

/** The two shot URLs a state is judged by: the screen with live data, and in `state`. Same URLs as the frames' own images. */
export function stateShotUrls(
  shotUrl: (q: CanvasShotQuery) => string,
  s: Screen,
  state: string,
  decl: DataStates | null,
  reloadKey: number,
): { live: string; state: string } {
  const q = (route: string): CanvasShotQuery => ({ route, w: s.w, h: s.h, theme: s.theme, branch: s.branch === "main" ? "main" : null, v: `${SHOT_BOOT}-${reloadKey}` });
  const { dataState: _d, ...live } = s;
  return { live: shotUrl(q(screenRoute(live, decl))), state: shotUrl(q(stateRoute(s, state, decl))) };
}

/** The verdict for one state, checked once `urls` is given (null = don't check yet). */
export function useStateVerdict(urls: { live: string; state: string } | null): StateVerdict {
  const key = urls ? `${urls.live}\n${urls.state}` : "";
  const [done, setDone] = useState<{ key: string; verdict: Exclude<StateVerdict, "checking"> } | null>(null);
  useEffect(() => {
    if (!urls) return;
    let live = true;
    void checkState(urls.live, urls.state).then((verdict) => live && setDone({ key, verdict }));
    return () => {
      live = false;
    };
    // The URLs are the key.
  }, [key]);
  if (!urls) return "unknown";
  return done?.key === key ? done.verdict : "checking";
}
