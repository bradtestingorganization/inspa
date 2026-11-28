/**
 * Render once (the Design system UX docs page): a component preview on the Design system page and in the System tab's hover
 * card is a picture, taken once by the CLI's headless browser (`GET /api/canvas/shot` of the harness page, kept on
 * disk and keyed by the project's source) and then only shown. Only the component being looked at closely (the
 * selected sheet) runs live.
 *
 * - The picture's address changes only when the app changes (`version`: the reload count, bumped by an edit or a hot
 *   update), so panning, zooming, selecting and switching tabs never ask for it again, and a source change re-shoots.
 * - `rendered` remembers, for this UI's life, which pictures have loaded and which failed. A cell that remounts (the
 *   page shown again, a sheet scrolled back) shows its picture at once instead of a blank box; a picture that failed
 *   (no screenshot browser on this machine) falls back to the live frame, by the lazy rule, so nothing is lost.
 */
import type { CanvasShotQuery } from "./CanvasShot.js";

/** The harness page's path and query on the app (what the shot service opens), from its full address. */
export function harnessRoute(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch {
    return null;
  }
}

/** The shot of one cell: the harness at the cell's size, re-taken only when `version` changes. */
export function cellShotQuery(url: string | null, w: number, h: number, version: string): CanvasShotQuery | null {
  const route = harnessRoute(url);
  return route ? { route, w: Math.max(100, Math.round(w)), h: Math.max(100, Math.round(h)), v: version } : null;
}

export type RenderState = "loaded" | "failed";

/** What this UI has seen of each picture (by address). */
export class RenderedCache {
  private readonly states = new Map<string, RenderState>();
  constructor(private readonly max = 2000) {}
  get(src: string): RenderState | undefined {
    return this.states.get(src);
  }
  set(src: string, state: RenderState): void {
    this.states.delete(src);
    this.states.set(src, state);
    while (this.states.size > this.max) this.states.delete(this.states.keys().next().value as string);
  }
  get size(): number {
    return this.states.size;
  }
  clear(): void {
    this.states.clear();
  }
}

/** The one cache the page and the tab share. */
export const rendered = new RenderedCache();

/**
 * How a cell shows: `live` (its own frame) when its sheet is the one selected or its picture failed, `image` when a
 * picture can be had, else `live` by the lazy mount rule (no shot service).
 */
export function cellMode(opts: { selected: boolean; shotSrc: string | null; cache?: RenderedCache }): "live" | "image" {
  if (opts.selected || !opts.shotSrc) return "live";
  return (opts.cache ?? rendered).get(opts.shotSrc) === "failed" ? "live" : "image";
}
