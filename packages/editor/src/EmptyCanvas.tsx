/**
 * The empty and first-load canvas (master doc › E03 Canvas, SH-6). Never a blank window:
 *
 * - **No routes**: a card centred on the canvas, "No screens found in <project>", with three ways in (Add a preview
 *   URL, Start a draft, Point at a route). Simple depth words it without routes: "No pages found yet".
 * - **First open**: the frames rise 8 px and fade in, 220 ms each, 40 ms apart, once, when they first arrive (never
 *   again when the document changes). Reduced motion: no motion, they are simply there.
 * - **App stopped**: the frames stay, at 60% opacity, as the blocks or snapshots they last showed, and the app status
 *   on the project island says Stopped.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { AppState } from "./session.js";
import { ExploreProjectCard } from "./drafts/ExploreProjectCard.js";
import { useFrameCommands } from "./frames/facts.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "./stores.js";

/** What the canvas shows: nothing yet (loading), the empty card, the frames dimmed (app stopped) or the frames. */
export type CanvasState = "loading" | "empty" | "stopped" | "frames";

export function canvasState(loaded: boolean, frames: number, app: AppState): CanvasState {
  if (!loaded) return "loading";
  if (frames === 0) return "empty";
  return app === "stopped" ? "stopped" : "frames";
}

/** The open file's depth (SY-3): "draft" or "repo". It follows the file; there is no switch. */
export type { Depth } from "./session.js";
import type { Depth } from "./session.js";

/** The empty card's words. */
export function emptyWords(project: string | null, depth: Depth): { title: string; body: string } {
  if (depth === "draft") return { title: "No pages found yet", body: "inspa couldn't find a page of this app to show. Pick a way in." };
  return {
    title: `No screens found in ${project ?? "this project"}`,
    body: "inspa looked for routes in this app and found none it could open. Pick a way in.",
  };
}

/** First open: each frame rises for RISE_MS, RISE_GAP_MS after the one before it. */
export const RISE_MS = 220;
export const RISE_GAP_MS = 40;
/** When frame `i` starts to rise, in ms after the frames arrive. */
export const riseDelay = (i: number) => i * RISE_GAP_MS;
/** When the last of `n` frames has risen. */
export const riseTotal = (n: number) => (n > 0 ? riseDelay(n - 1) + RISE_MS : 0);

export function EmptyCanvas({ depth = "repo" }: { depth?: Depth }) {
  const loaded = useDoc((s) => s.loaded);
  const count = useDoc((s) => s.frames.length);
  const app = useSession((s) => s.app.state);
  const project = useSession((s) => s.project);
  const { addPreviewUrl, startDraft: hostStart, pointAtRoute } = useCommands();
  // The host's own start, else a blank draft frame (the Draft tool's, FR-9) in the middle of the empty canvas.
  const create = useFrameCommands().blank?.create;
  const view = useViewApi();
  const startDraft = hostStart ?? (create ? () => void create({ x: 0, y: 0 }).then((id) => id && view.getState().select(id)) : undefined);
  if (canvasState(loaded, count, app) !== "empty") return null;
  const words = emptyWords(project, depth);
  return (
    // ed-pop: a press on the card is not a pan of the canvas under it.
    <div className="ed-pop ed-empty-card" role="region" aria-label={words.title} data-testid="editor-canvas-empty">
      <span className="ed-empty-t">{words.title}</span>
      <span>{words.body}</span>
      <div className="ed-empty-a">
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--primary ip-kit-btn--sm"
          disabled={!addPreviewUrl}
          title={addPreviewUrl ? undefined : "Arrives with Connections (#312)"}
          onClick={addPreviewUrl}
        >
          Add a preview URL
        </button>
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--sm"
          disabled={!startDraft}
          title={startDraft ? undefined : "Arrives with the Draft tool (#312)"}
          onClick={startDraft}
        >
          Start a draft
        </button>
        <button
          type="button"
          className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm"
          disabled={!pointAtRoute}
          title={pointAtRoute ? undefined : "Arrives with the Screens panel (#312)"}
          onClick={pointAtRoute}
        >
          {depth === "draft" ? "Point at a page" : "Point at a route"}
        </button>
      </div>
      <ExploreProjectCard />
    </div>
  );
}

/**
 * The canvas's arrival and stopped states, on the canvas element (outside React, like the camera): `data-app` says
 * the app's state (a stopped app dims the frames), and `data-arriving` plays the first-open rise once, with each
 * frame's place in the order as `--ed-i`.
 */
export function useCanvasArrival(root: RefObject<HTMLDivElement | null>) {
  const app = useSession((s) => s.app.state);
  const loaded = useDoc((s) => s.loaded);
  const count = useDoc((s) => s.frames.length);
  const reduced = useView((s) => s.reducedMotion);
  const arrived = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  useLayoutEffect(() => {
    const el = root.current;
    if (el) el.dataset.app = app;
  }, [root, app]);

  // Before the first paint of the frames, so none of them shows before it rises.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el || arrived.current || !loaded || count === 0) return;
    arrived.current = true;
    if (reduced) return;
    el.querySelectorAll<HTMLElement>("[data-frame]").forEach((f, i) => f.style.setProperty("--ed-i", String(i)));
    el.dataset.arriving = "";
    // Once, for the frames that came first: frames added later appear without it.
    timer.current = setTimeout(() => delete el.dataset.arriving, riseTotal(count) + 50);
  }, [root, loaded, count, reduced]);
}
