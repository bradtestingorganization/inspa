/**
 * Cached screenshot of a canvas screen (#415): what an off-screen or zoomed-out screen shows
 * instead of a live iframe. The image comes from `GET /api/canvas/shot` (the CLI's headless
 * browser, ../../cli/src/canvas-shot-api.ts); its `v` changes on every hot reload so an edit
 * re-shoots. Until it loads (or if it can't), the screen's name shows as before.
 *
 * Load perf: the CLI keeps shots on disk keyed by the project's source (../../cli/src/canvas-shot-api.ts), so the
 * same URL across restarts is the same picture while the app has not changed, and the browser revalidates it (ETag).
 * `cachedOnly` asks for a kept shot only (a 404 at once otherwise, the shot taken later in the background): what
 * the canvas shows under a frame as it opens, so the headless browser never competes with the frames loading.
 */
import { useState } from "react";

export interface CanvasShotQuery {
  route: string;
  w: number;
  h: number;
  theme?: string | null | undefined;
  branch?: "main" | null | undefined;
  /** Cache key: changes when the app changed (hot reload). */
  v: string;
  /** Only a shot already taken (`cache=only`): none (a 404) rather than waiting for one. */
  cachedOnly?: boolean | undefined;
}

/** `/api/canvas/shot?route=…&w=…&h=…[&theme=…][&branch=main]&v=…` under `base`. */
export function canvasShotPath(base: string, q: CanvasShotQuery): string {
  const p = new URLSearchParams({ route: q.route, w: String(Math.round(q.w)), h: String(Math.round(q.h)) });
  if (q.theme) p.set("theme", q.theme);
  // No forced theme: the shot takes the viewer's colour scheme, so it looks like the live frame does (an app that
  // follows the system turns dark in both, not only once it is clicked).
  else if (viewerScheme() === "dark") p.set("scheme", "dark");
  if (q.branch === "main") p.set("branch", "main");
  p.set("v", q.v);
  if (q.cachedOnly) p.set("cache", "only");
  return `${base}/api/canvas/shot?${p.toString()}`;
}

function viewerScheme(): "light" | "dark" {
  try {
    return globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

/**
 * With the reload count it makes `v`. It was this UI's boot time (so a restarted UI never reused a stale shot); the
 * server now keys shots by the project's source, so it is fixed and a restarted UI reuses the shots kept on disk.
 */
export const SHOT_BOOT = "s";

export function CanvasShot({ src, title, onLoaded }: { src: string; title: string; onLoaded?: () => void }) {
  const [state, setState] = useState<{ src: string; ok: boolean | null }>({ src, ok: null });
  // A new src (an edit, a new theme) starts over: loading, then shown or hidden.
  const cur = state.src === src ? state : { src, ok: null };
  if (cur.ok === false) return null;
  return (
    <img
      className="ip-screen-shot"
      data-testid="canvas-screen-shot"
      data-loaded={cur.ok ? "true" : undefined}
      src={src}
      alt={`Screenshot of ${title}`}
      draggable={false}
      decoding="async"
      onLoad={() => {
        setState({ src, ok: true });
        onLoaded?.();
      }}
      onError={() => setState({ src, ok: false })}
    />
  );
}
