/**
 * The empty and first-load canvas (master doc › E03 Canvas, SH-6). Never a blank window:
 *
 * - **No screens**: a card centred on the canvas, "No screens found in <project>", with three ways in (Add a preview
 *   URL, Start a draft, Point at a route). Simple depth words it without routes: "No pages found yet".
 * - **No routes** (#1543): the first open of an app inspa found no routes in (a single-page app with no router) shows
 *   the app's one screen, `/`, with the same card centred over it, saying so: "No routes found in <project>". Close
 *   (or Esc, or any of its ways in) puts it away for good; it also goes once a second screen is on the canvas.
 * - **First open** (V3-02 MO-CV-5): each frame rises 12 px and fades in on soft after its first paint, 40 ms apart in
 *   flow order, once (useCanvasArrival). Reduced motion: opacity only, 120 ms, together. Frames added later enter
 *   where they land (MO-CV-11). The empty card enters on soft with its buttons staggered (MO-CV-12).
 * - **App stopped**: the frames stay, at 60% opacity, as the blocks or snapshots they last showed, and the app status
 *   on the project island says Stopped.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { AppState } from "./session.js";
import { ExploreProjectCard } from "./drafts/ExploreProjectCard.js";
import { can } from "./people/roles.js";
import { useRole } from "./people/useRole.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "./stores.js";
import { useLiquid } from "./useLiquid.js";
import { liquid } from "@inspa/kit/motion";

/** What the canvas shows: nothing yet (loading), the empty card, the frames dimmed (app stopped) or the frames. */
export type CanvasState = "loading" | "empty" | "stopped" | "frames";

export function canvasState(loaded: boolean, frames: number, app: AppState): CanvasState {
  if (!loaded) return "loading";
  if (frames === 0) return "empty";
  return app === "stopped" ? "stopped" : "frames";
}

/**
 * Which SH-6 card the canvas shows: "empty" (no screen at all), "no-routes" (a first open of an app with no routes,
 * over its one screen, until closed or a second screen arrives) or none.
 */
export type CanvasCard = "empty" | "no-routes" | null;

export function canvasCard(loaded: boolean, frames: number, app: AppState, noRoutes: boolean): CanvasCard {
  const state = canvasState(loaded, frames, app);
  if (state === "empty") return "empty";
  return state !== "loading" && noRoutes && frames === 1 ? "no-routes" : null;
}

/** The open file's depth (SY-3): "draft" or "repo". It follows the file; there is no switch. */
export type { Depth } from "./session.js";
import type { Depth } from "./session.js";

/** The empty card's words; `card` "no-routes" words it for the app's one screen under it. */
export function emptyWords(project: string | null, depth: Depth, card: CanvasCard = "empty"): { title: string; body: string } {
  if (card === "no-routes") {
    const app = project ?? "this app";
    if (depth === "draft")
      return { title: "Only one page found", body: `inspa opened ${app}'s start page. Pick another way in, or close this and design on it.` };
    return {
      title: `No routes found in ${app}`,
      body: "inspa opened the app's one screen, at /. Pick another way in, or close this and design on it.",
    };
  }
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
  const noRoutes = useDoc((s) => s.pages.noRoutes === true);
  const app = useSession((s) => s.app.state);
  const project = useSession((s) => s.project);
  const { addPreviewUrl, pointAtRoute, dismissNoRoutes } = useCommands();
  // Closed here at once (acknowledged in the same frame); the host saves the layout so it stays closed.
  const [closed, setClosed] = useState(false);
  // A new draft is the empty canvas itself (E16): Draw puts a tool in hand and you draw on it, no frame needed.
  const view = useViewApi();
  const startDraw = can(useRole(), "edit") ? () => view.getState().setDraw("rect") : undefined;
  const card = canvasCard(loaded, count, app, noRoutes && !closed);
  if (!card) return null;
  if (card === "empty") return <EmptyCard depth={depth} project={project} addPreviewUrl={addPreviewUrl} pointAtRoute={pointAtRoute} startDraw={startDraw} />;
  const close = () => {
    setClosed(true);
    dismissNoRoutes?.();
  };
  // Any way in also puts the card away: what it opens (a tool in hand, a sheet) needs the canvas.
  const then = (go: (() => void) | undefined) =>
    go &&
    (() => {
      close();
      go();
    });
  return (
    <EmptyCard
      card="no-routes"
      depth={depth}
      project={project}
      addPreviewUrl={then(addPreviewUrl)}
      pointAtRoute={then(pointAtRoute)}
      startDraw={then(startDraw)}
      onClose={close}
    />
  );
}

/**
 * The empty card (V3-02 design 8, MO-CV-12): it enters on soft from scale .96 and 6 px down (liquid.enter, which sets
 * data-state), and its buttons fade up after it, 24 ms apart (`data-stagger`). Reduced motion: opacity only.
 */
function EmptyCard({
  card = "empty",
  depth,
  project,
  addPreviewUrl,
  pointAtRoute,
  startDraw,
  onClose,
}: {
  card?: "empty" | "no-routes";
  depth: Depth;
  project: string | null;
  addPreviewUrl: (() => void) | undefined;
  pointAtRoute: (() => void) | undefined;
  startDraw: (() => void) | undefined;
  onClose?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLiquid(ref, false, { spring: "soft" });
  const words = emptyWords(project, depth, card);
  // Esc closes the no-routes card, unless something nearer (a menu, a sheet) took the key first.
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    // ed-pop: a press on the card is not a pan of the canvas under it.
    <div ref={ref} className="ed-pop ed-empty-card" role="region" aria-label={words.title} data-testid="editor-canvas-empty" data-card={card}>
      <span className="ed-empty-h">
        <span className="ed-empty-t">{words.title}</span>
        {onClose ? (
          <button
            type="button"
            className="ed-empty-x ed-press"
            aria-label="Close"
            title="Close · Esc"
            onClick={onClose}
            data-testid="editor-canvas-empty-close"
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
            </svg>
          </button>
        ) : null}
      </span>
      <span>{words.body}</span>
      <div className="ed-empty-a">
        <button
          type="button"
          data-stagger=""
          className="ip-kit-btn ip-kit-btn--primary ip-kit-btn--sm"
          disabled={!addPreviewUrl}
          title={addPreviewUrl ? undefined : "Arrives with Connections (#312)"}
          onClick={addPreviewUrl}
        >
          Add a preview URL
        </button>
        <button type="button" data-stagger="" className="ip-kit-btn ip-kit-btn--sm" disabled={!startDraw} onClick={startDraw}>
          Draw on the canvas
        </button>
        <button
          type="button"
          data-stagger=""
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

/** At most this many frames rise one after another; the rest rise with the last of them (V3-02 MO-CV-5). */
export const RISE_MAX_SEQUENCE = 8;
/** The rise waits for the first frames' first paint at most this long; then the ones still loading rise under their skeleton. */
export const PAINT_WAIT_MS = 2500;

/**
 * The canvas's arrival and stopped states, on the canvas element and its frames (outside React, like the camera):
 * `data-app` says the app's state (a stopped app dims the frames), and the first open plays once (V3-02 MO-CV-5,
 * T-CV-09): the camera is already at the fit; every frame waits, hidden, for its first paint (`data-painted`, set by
 * FrameBody: at once for a block or a snapshot, on load for a live app), then they rise 12 px and fade in on the soft
 * spring in flow order, 40 ms apart (8 in sequence at most). Each frame says `data-state` opening, then open. A camera
 * move while they arrive lets the rest rise at once. Reduced motion: opacity only, 120 ms, together. Frames added
 * later are simply open.
 */
export function useCanvasArrival(root: RefObject<HTMLDivElement | null>) {
  const app = useSession((s) => s.app.state);
  const loaded = useDoc((s) => s.loaded);
  const count = useDoc((s) => s.frames.length);
  const reduced = useView((s) => s.reducedMotion);
  const arrived = useRef(false);
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);

  useLayoutEffect(() => {
    const el = root.current;
    if (el) el.dataset.app = app;
  }, [root, app]);

  // Before the first paint of the frames, so none of them shows before it rises.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const frames = () => Array.from(el.querySelectorAll<HTMLElement>(".ed-frames > [data-frame]"));
    if (arrived.current) {
      // A frame added after the first open (V3-02 MO-CV-11) enters where it lands, from scale .96 on soft; liquid sets
      // its data-state (reduced motion: opacity only, 120 ms).
      for (const f of frames()) if (!f.dataset.state) void liquid.enter(f, { spring: "soft", reduce: reduced });
      return;
    }
    if (!loaded || count === 0) return;
    arrived.current = true;
    const first = frames();
    el.dataset.arriving = "";
    if (reduced) el.dataset.arriveNow = "";
    first.forEach((f, i) => {
      f.style.setProperty("--ed-i", String(Math.min(i, RISE_MAX_SEQUENCE - 1)));
      f.dataset.state = "closed";
    });
    const done = new Set<HTMLElement>();
    const onEnd = (e: AnimationEvent) => {
      const f = e.target as HTMLElement;
      if (!first.includes(f) || (e.animationName !== "ed-arrive" && e.animationName !== "k-fade") || f.dataset.state !== "opening") return;
      f.dataset.state = "open";
      done.add(f);
      if (done.size === first.length) finish();
    };
    // Any camera input while they arrive: the rest rise at once, no stagger left to wait for.
    const hurry = () => {
      el.dataset.arriveNow = "";
    };
    let wait: ReturnType<typeof setTimeout> | null = null;
    let mo: MutationObserver | null = null;
    let safety: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (wait) clearTimeout(wait);
      if (safety) clearTimeout(safety);
      mo?.disconnect();
      el.removeEventListener("animationend", onEnd);
      el.removeEventListener("wheel", hurry);
      el.removeEventListener("pointerdown", hurry);
      for (const f of first) if (f.isConnected) f.dataset.state = "open";
      delete el.dataset.arriving;
      delete el.dataset.arriveNow;
      cleanup.current = null;
    };
    cleanup.current = finish;
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      mo?.disconnect();
      if (wait) clearTimeout(wait);
      for (const f of first) f.dataset.state = "opening";
      // animationend opens each one; whatever never animates (hidden, detached) is open soon after the last should be.
      safety = setTimeout(finish, riseTotal(Math.min(first.length, RISE_MAX_SEQUENCE)) + 1000);
    };
    const painted = () => first.every((f) => f.hasAttribute("data-painted") || !f.isConnected);
    el.addEventListener("animationend", onEnd);
    el.addEventListener("wheel", hurry, { passive: true });
    el.addEventListener("pointerdown", hurry);
    // Reduced motion keeps the meaning (they arrive) without the wait: together, at once.
    if (reduced || painted()) start();
    else {
      mo = new MutationObserver(() => painted() && start());
      for (const f of first) mo.observe(f, { attributes: true, attributeFilter: ["data-painted"] });
      wait = setTimeout(start, PAINT_WAIT_MS);
    }
  }, [root, loaded, count, reduced]);
}
