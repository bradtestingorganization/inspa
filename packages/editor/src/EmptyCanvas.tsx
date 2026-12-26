/**
 * The empty and first-load canvas (master doc › E03 Canvas, SH-6). Never a blank window:
 *
 * - **A new project** has no page yet: a card in the middle of the canvas with the ways to make the first one (describe
 *   it, start from a ready-made page), and the chat has the keys.
 * - **Every page taken off**: a card that brings them back.
 * - **One page** (#1543): the first open of an app inspa found no routes in (a single-page app with no router) shows
 *   the app's one screen, `/`, with a card over it, saying so. Close (or Esc, or any of its ways in, or picking the
 *   page or anything on it) puts it away for good; it also goes once a second screen is on the canvas.
 * - **First open** (V3-02 MO-CV-5): each frame rises 12 px and fades in on soft after its first paint, 40 ms apart in
 *   flow order, once (useCanvasArrival). Reduced motion: opacity only, 120 ms, together. Frames added later enter
 *   where they land (MO-CV-11). The empty card enters on soft with its buttons staggered (MO-CV-12).
 * - **App stopped**: the frames stay, at 60% opacity, as the blocks or snapshots they last showed, and the app status
 *   on the project island says Stopped.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { compose } from "./composer/compose.js";
import type { AppState } from "./session.js";
import { can } from "./people/roles.js";
import { useRole } from "./people/useRole.js";
import { canvasScene, drawnBoxes } from "./scene/canvasScene.js";
import { useCommands, useDoc, useSession, useView, useViewApi } from "./stores.js";
import { useLiquid } from "./useLiquid.js";
import { createRunsStore, isLive, type RunsStore } from "./runs/store.js";
import { useStore } from "zustand";
import { dur, liquid, stagger } from "@inspa/kit/motion";

/** What the canvas shows: nothing yet (loading), the empty card, the frames dimmed (app stopped) or the frames. */
export type CanvasState = "loading" | "empty" | "stopped" | "frames";

export function canvasState(loaded: boolean, frames: number, app: AppState): CanvasState {
  if (!loaded) return "loading";
  if (frames === 0) return "empty";
  return app === "stopped" ? "stopped" : "frames";
}

/**
 * Which card the canvas shows: "first-page" (a new project, with no page yet), "empty" (every page was taken off it),
 * "no-routes" (a first open of an app with one page, over it, until closed or a second page arrives) or none.
 */
export type CanvasCard = "first-page" | "empty" | "no-routes" | null;

export function canvasCard(loaded: boolean, frames: number, app: AppState, pages: { noRoutes?: boolean; blank?: boolean } = {}): CanvasCard {
  const state = canvasState(loaded, frames, app);
  if (state === "empty") return pages.blank ? "first-page" : "empty";
  return state !== "loading" && pages.noRoutes && frames === 1 ? "no-routes" : null;
}

/** The card's words. */
export function emptyWords(project: string | null, card: Exclude<CanvasCard, null>): { title: string; body: string } {
  if (card === "first-page")
    return { title: "Make your first page", body: "Describe it in the chat, or start from one of these. It becomes the page your app opens on." };
  if (card === "no-routes")
    return {
      title: `One page found in ${project ?? "this app"}`,
      body: "It is the page your app opens on. Click anything on it to change it, or ask for another page in the chat.",
    };
  return { title: "No pages on the canvas", body: "Your app still has its pages. They are only off the canvas." };
}

/** First open: each frame rises for RISE_MS, RISE_GAP_MS after the one before it. */
export const RISE_MS = dur.soft;
export const RISE_GAP_MS = stagger;
/** When frame `i` starts to rise, in ms after the frames arrive. */
export const riseDelay = (i: number) => i * RISE_GAP_MS;
/** When the last of `n` frames has risen. */
export const riseTotal = (n: number) => (n > 0 ? riseDelay(n - 1) + RISE_MS : 0);

const NO_RUNS = createRunsStore();

/** What is drawn on the canvas itself: a card in the middle of it would be in the way. */
function useDrawn(): boolean {
  const { doc } = canvasScene();
  const read = useCallback(() => drawnBoxes().length > 0, []);
  const [drawn, setDrawn] = useState(read);
  useEffect(() => {
    const sync = () => setDrawn(read());
    sync();
    doc.on("update", sync);
    return () => doc.off("update", sync);
  }, [doc, read]);
  return drawn;
}

export function EmptyCanvas({ runs }: { runs?: RunsStore }) {
  const loaded = useDoc((s) => s.loaded);
  const count = useDoc((s) => s.frames.length);
  const pages = useDoc((s) => s.pages);
  const app = useSession((s) => s.app.state);
  const project = useSession((s) => s.project);
  const { pointAtRoute, dismissNoRoutes, addPages, firstPages, addFirstPage } = useCommands();
  // Closed here at once (acknowledged in the same frame); the host saves the layout so it stays closed.
  const [closed, setClosed] = useState(false);
  const drawing = useView((s) => s.draw !== null);
  const drawn = useDrawn();
  const picked = useView((s) => s.selected !== null);
  const making = useStore(runs ?? NO_RUNS, (s) => s.runs.some(isLive));
  const view = useViewApi();
  const edits = can(useRole(), "edit");
  const card = canvasCard(loaded, count, app, { ...pages, noRoutes: pages.noRoutes === true && !closed });
  // A new project opens ready to type in. After that the keys stay where they are (undo can empty the canvas again).
  const met = useRef(false);
  useEffect(() => {
    if (!loaded || met.current) return;
    met.current = true;
    if (card === "first-page") compose({});
  }, [loaded, card]);
  // Picking the page or something on it is working on it: the card would cover the middle of the page and take its clicks.
  useEffect(() => {
    if (card !== "no-routes" || !picked) return;
    setClosed(true);
    dismissNoRoutes?.();
  }, [card, picked, dismissNoRoutes]);
  if (!card || (card !== "no-routes" && (drawing || drawn))) return null;
  // The page asked for shows up when it is written; until then the card says so, with no other way to start one.
  if (card === "first-page" && making)
    return (
      <EmptyCard
        key="making"
        card={card}
        words={{ title: "Making your first page", body: "It shows up here when it's ready. The chat says what is happening." }}
      />
    );
  const draw = edits ? () => view.getState().setDraw("rect") : undefined;
  if (card === "first-page")
    return (
      <EmptyCard card={card} project={project}>
        {edits && firstPages && addFirstPage ? <FirstPages load={firstPages} add={addFirstPage} /> : null}
        <div className="ed-empty-a">
          <Describe />
        </div>
      </EmptyCard>
    );
  if (card === "empty")
    return (
      <EmptyCard card={card} project={project}>
        <div className="ed-empty-a">
          {addPages && (
            <button
              type="button"
              data-stagger=""
              className="ip-kit-btn ip-kit-btn--primary ip-kit-btn--sm"
              onClick={() => addPages(pages.missing.length ? pages.missing : ["/"])}
            >
              Bring them back
            </button>
          )}
          {draw && <Quiet onClick={draw}>Draw on the canvas</Quiet>}
        </div>
      </EmptyCard>
    );
  const close = () => {
    setClosed(true);
    dismissNoRoutes?.();
  };
  // Any way in also puts the card away: what it opens (a tool in hand, a sheet) needs the canvas.
  const then = (go: () => void) => () => {
    close();
    go();
  };
  return (
    <EmptyCard card={card} project={project} onClose={close}>
      <div className="ed-empty-a">
        {draw && <Quiet onClick={then(draw)}>Draw on the canvas</Quiet>}
        {pointAtRoute && <Quiet onClick={then(pointAtRoute)}>Open another page</Quiet>}
      </div>
    </EmptyCard>
  );
}

/** Points at the message box, which lights up (Composer.tsx `data-asked`): the keys may be in it already. */
function Describe() {
  const [asked, setAsked] = useState(false);
  return (
    <button
      type="button"
      data-stagger=""
      className="ip-kit-btn ip-kit-btn--primary ip-kit-btn--sm"
      onClick={() => {
        compose({ where: "app" });
        setAsked(true);
      }}
    >
      {asked ? (
        <>
          <svg
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M13 8H3M7 4L3 8l4 4" />
          </svg>
          Type it in the chat
        </>
      ) : (
        "Describe it"
      )}
    </button>
  );
}

function Quiet({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" data-stagger="" className="ip-kit-btn ip-kit-btn--sm" onClick={onClick}>
      {children}
    </button>
  );
}

/** A small sketch of each ready-made first page. */
const SKETCH: Record<string, ReactNode> = {
  landing: (
    <>
      <path d="M8 10h12M56 10h8M8 24h34M8 30h24" />
      <rect x="8" y="35" width="12" height="4" rx="1" data-on="" />
      <path d="M8 46h16M28 46h16M48 46h16" />
    </>
  ),
  dashboard: (
    <>
      <path d="M8 10h18" />
      <rect x="54" y="8" width="10" height="4" rx="1" data-on="" />
      <rect x="8" y="16" width="16" height="9" rx="1.5" />
      <rect x="28" y="16" width="16" height="9" rx="1.5" />
      <rect x="48" y="16" width="16" height="9" rx="1.5" />
      <path d="M8 32h56M8 38h56M8 44h56" />
    </>
  ),
  "sign-in": (
    <>
      <rect x="22" y="7" width="28" height="36" rx="2.5" />
      <path d="M27 14h12" />
      <rect x="27" y="19" width="18" height="4.5" rx="1" />
      <rect x="27" y="26.5" width="18" height="4.5" rx="1" />
      <rect x="27" y="35" width="18" height="4" rx="1" data-on="" />
    </>
  ),
  settings: (
    <>
      <path d="M16 9h14" />
      <rect x="16" y="14" width="40" height="11" rx="1.5" />
      <rect x="16" y="28" width="40" height="9" rx="1.5" />
      <rect x="16" y="41" width="12" height="4" rx="1" data-on="" />
    </>
  ),
  simple: (
    <>
      <path d="M20 15h20" />
      <rect x="20" y="21" width="32" height="5" rx="1" />
      <rect x="20" y="31" width="14" height="4.5" rx="1" data-on="" />
    </>
  ),
};

function FirstPages({ load, add }: { load: () => Promise<Array<{ id: string; name: string }>>; add: (id: string) => Promise<void> }) {
  const [pages, setPages] = useState<Array<{ id: string; name: string }>>([]);
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    load().then(
      (p) => live && setPages(p),
      () => undefined, // the other ways in are still there
    );
    return () => {
      live = false;
    };
  }, [load]);
  if (!pages.length) return null;
  const pick = (id: string) => {
    setAdding(id);
    setError(null);
    // The card goes when the page is on the canvas.
    add(id).catch((e: unknown) => {
      setAdding(null);
      setError(e instanceof Error && e.message ? e.message : "The page wasn't made. Try again.");
    });
  };
  return (
    <>
      <div className="ed-first" role="group" aria-label="Start from">
        {pages.map((p) => (
          <button
            key={p.id}
            type="button"
            data-stagger=""
            disabled={adding !== null}
            aria-busy={adding === p.id}
            data-testid={`first-page-${p.id}`}
            onClick={() => pick(p.id)}
          >
            <svg viewBox="0 0 72 50" aria-hidden="true">
              {SKETCH[p.id]}
            </svg>
            {adding === p.id ? "Adding…" : p.name}
          </button>
        ))}
      </div>
      {error && (
        <span className="ed-first-bad" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

/**
 * The card (V3-02 design 8, MO-CV-12): it enters on soft from scale .96 and 6 px down (liquid.enter, which sets
 * data-state), and its buttons fade up after it, 24 ms apart (`data-stagger`). Reduced motion: opacity only.
 */
function EmptyCard({
  card,
  project = null,
  words = emptyWords(project, card),
  onClose,
  children,
}: {
  card: Exclude<CanvasCard, null>;
  project?: string | null;
  words?: { title: string; body: string };
  onClose?: () => void;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLiquid(ref, false, { spring: "soft" });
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
      {children}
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
