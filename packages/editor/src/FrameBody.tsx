/**
 * What a frame shows inside its edge (master doc › E03 Canvas, SH-3), at the detail lod.ts gives it:
 *
 * - block: nothing to show yet: a skeleton while its first tile is on its way, or a line saying why there is none (the
 *   page needs an example URL, or its picture could not be made);
 * - snapshot: the tile from the frame's last load (SnapshotSource), refreshed when the source says so; a draft keeps
 *   its own dashed sheet;
 * - live: the app in an iframe. The snapshot stays under it until the app has loaded, then the app crossfades in over
 *   it in 120 ms (opacity only, so it stays with reduced motion, SY-2): never a white flash. With no snapshot to hold
 *   the frame, a skeleton shows, but only after 300 ms.
 *
 * Each FrameBody reads only its own frame's detail and tile, so a camera move renders none of them until a frame
 * changes tier (detail.ts plans from the camera subscription).
 */
import "@inspa/kit/canvas.css";
import "./runs/editing.css";
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createDetailStore, type DetailStore } from "./detail.js";
import type { Frame } from "./doc.js";
import { CROSSFADE_MS, showSkeleton, showSnapshotSkeleton, SKELETON_MS, tierChange, type Detail, type TierChange } from "./lod.js";
import { NO_SNAPSHOTS, type SnapshotSource } from "./snapshots.js";
import { matchRoute, needsExample } from "./flow/routes.js";
import { EditorContext, useCommands, useSession, useView, useViewApi } from "./stores.js";
import { HISTORY_MOVED_EVENT } from "./overlay/useDirectEdit.js";
import { FrameStatus, useFrameStatusClass, useShowsSnapshot } from "./frames/FrameStatus.js";
import { SampleOffer } from "./frames/SampleChip.js";
import { COMING_SOON } from "./frames/commands.js";
import { useAppLook, useFrameCommands, useFrameFacts } from "./frames/facts.js";
import { useFrameAura, useFrameHolding, useFrameRipples, useFrameSkeletons } from "./runs/editingFrames.js";

interface LodContextValue {
  detail: DetailStore;
  snapshots: SnapshotSource;
}

const LodContext = createContext<LodContextValue | null>(null);
export const LodProvider = LodContext.Provider;

/**
 * The canvas's level of detail: one detail store per set of stores and snapshot source, following them while the
 * canvas is mounted, sized from the canvas element (`root`) and kept to its size as the window changes. Give the
 * result to <LodProvider> round the frames.
 */
export function useLevelOfDetail(root: React.RefObject<HTMLElement | null>, snapshots: SnapshotSource = NO_SNAPSHOTS): LodContextValue {
  const editor = useContext(EditorContext);
  if (!editor) throw new Error("@inspa/editor: no <Editor> above the canvas");
  const { view, doc } = editor;
  const value = useMemo(() => ({ detail: createDetailStore({ view, doc, snapshots }), snapshots }), [view, doc, snapshots]);
  useLayoutEffect(() => {
    const d = value.detail;
    const el = root.current;
    // Sized and planned before the first paint (connect plans at once), so no frame shows the wrong detail first.
    if (el) d.resize(el.clientWidth, el.clientHeight);
    const stop = d.connect();
    const ro = typeof ResizeObserver === "undefined" || !el ? null : new ResizeObserver(() => d.resize(el.clientWidth, el.clientHeight));
    if (el) ro?.observe(el);
    return () => {
      ro?.disconnect();
      stop();
    };
  }, [value, root]);
  return value;
}

function useLod(): LodContextValue {
  const ctx = useContext(LodContext);
  if (!ctx) throw new Error("@inspa/editor: no <LodProvider> above this frame");
  return ctx;
}

/** This frame's detail, from the detail store: renders only when it changes. */
export function useFrameDetail(frameId: string): Detail {
  const { detail } = useLod();
  const subscribe = useCallback((cb: () => void) => detail.subscribe(frameId, cb), [detail, frameId]);
  const read = () => detail.get(frameId);
  return useSyncExternalStore(subscribe, read, read);
}

/** This frame's snapshot tile, or null: renders only when its own tile changes. */
export function useSnapshot(frameId: string): string | null {
  const { snapshots } = useLod();
  const subscribe = useCallback((cb: () => void) => snapshots.subscribe((id) => id === frameId && cb()), [snapshots, frameId]);
  const read = () => snapshots.get(frameId);
  return useSyncExternalStore(subscribe, read, read);
}

/** Whether this frame has no tile because it could not be made. */
function useSnapshotFailed(frameId: string): boolean {
  const { snapshots } = useLod();
  const subscribe = useCallback((cb: () => void) => snapshots.subscribe((id) => id === frameId && cb()), [snapshots, frameId]);
  const read = () => snapshots.failed?.(frameId) ?? false;
  return useSyncExternalStore(subscribe, read, read);
}

/** What is wrong with the page the frame's picture shows: `missing` is the app's own "not found". */
function usePictureNote(frameId: string, note: "missing" | "crashed"): boolean {
  const { snapshots } = useLod();
  const subscribe = useCallback((cb: () => void) => snapshots.subscribe((id) => id === frameId && cb()), [snapshots, frameId]);
  const read = () => snapshots[note]?.(frameId) ?? false;
  return useSyncExternalStore(subscribe, read, read);
}

/** The frame's inside: the .ed-frame box, at its detail. */
export const FrameBody = memo(function FrameBody({ frame: f }: { frame: Frame }) {
  const detail = useFrameDetail(f.id);
  const tile = useSnapshot(f.id);
  const snap = !f.draft && detail !== "block" ? tile : null;
  const draft = !!f.draft && detail !== "block";
  const asks = !f.draft && needsExample(f.route);
  const failed = useSnapshotFailed(f.id);
  const missing = usePictureNote(f.id, "missing") && !f.draft && detail !== "block";
  // Live, the page says so itself (FrameStatus).
  const crashed = usePictureNote(f.id, "crashed") && !f.draft && detail === "snapshot";
  // FR-8: a snapshot or a broken build fades the frame; a snapshot shows its last picture, not the app.
  const status = useFrameStatusClass(f.id);
  const stopped = useShowsSnapshot(f.id);
  const reduced = useView((s) => s.reducedMotion);
  const skeletons = useFrameSkeletons(f.id);
  const ripples = useFrameRipples(f.id);
  const holding = useFrameHolding(f.id);
  // FR-8: broken in the middle of a change, or with the build: its last good picture stays over the page.
  const { snapshots } = useLod();
  const facts = useFrameFacts(f.id);
  const cover = detail === "live" ? facts?.cover : undefined;
  // Said on the opened page only, and not where the agent's own tag already says it is working there.
  const opened = useView((s) => s.focusedFrame === f.id);
  const agentHere = useFrameAura(f.id) !== null;
  const kept = cover ? (snapshots.good?.(f.id) ?? null) : null;
  const [settledSnap, setSettledSnap] = useState<string | null>(null);
  const [holdBanner, setHoldBanner] = useState<{ url: string; closing: boolean } | null>(null);
  useEffect(() => {
    if (holding || kept) {
      const url = kept ?? settledSnap ?? snap;
      if (url) setHoldBanner({ url, closing: false });
      return;
    }
    setHoldBanner((cur) => {
      if (!cur) return null;
      return reduced ? null : { ...cur, closing: true };
    });
  }, [holding, kept, settledSnap, snap, reduced]);
  useEffect(() => {
    if (!holdBanner?.closing) return;
    const t = setTimeout(() => setHoldBanner(null), CROSSFADE_MS);
    return () => clearTimeout(t);
  }, [holdBanner]);
  // V3-02 MO-CV-5: the frame says when it has first painted (`data-painted` on its .ed-fr), so the first open raises it
  // only then: at once for a block, a snapshot or a draft, and for a live app when it has loaded.
  const box = useRef<HTMLDivElement>(null);
  const markPainted = useCallback(() => {
    const fr = box.current?.closest<HTMLElement>("[data-frame]");
    if (fr && !fr.hasAttribute("data-painted")) fr.dataset.painted = "";
  }, []);
  const live = detail === "live" && !!f.src && !stopped;
  // SH-3, SH-6: a tile not made or not loaded yet is pending: the
  // frame shows nothing for 300 ms, then the skeleton, and the tile crossfades in over it when it loads. Once any tile
  // has loaded, a refresh keeps the last picture until the new one is in, so only the first tile is ever pending.
  const pending = settledSnap === null && (!!snap || (detail === "block" && !!f.src && !failed));
  const snapImg = useRef<HTMLImageElement>(null);
  const snapLate = useLateFlag(pending);
  // Live, the same skeleton holds the frame (the 300 ms count from when the tile was first asked for, not from the tier
  // change) until the app has loaded over it; LiveApp's own skeleton is only for a frame with no tile at all.
  const [appIn, setAppIn] = useState<string | null>(null);
  useEffect(() => {
    if (!live) setAppIn(null);
  }, [live]);
  // A first change moves the page to a new design's app: the page it was made on stays on top until that one has loaded.
  const held = live && appIn && f.src && movedApp(appIn, f.src) ? appIn : null;
  const snapSkeleton = showSnapshotSkeleton(snapLate.elapsed, pending, snapLate.fading) && !(live && appIn === f.src);
  useLayoutEffect(() => {
    // A tile the browser already had can be decoded before React listens for its load.
    const img = snapImg.current;
    if (pending && img?.complete && img.naturalWidth > 0) setSettledSnap(img.currentSrc || snap);
  }, [pending, snap]);
  useLayoutEffect(() => {
    if (!live || snap) markPainted();
  }, [live, snap, markPainted]);
  // V3-02 MO-CV-6: a tier change crossfades in place. The new tier mounts under the old, which stays on top as a
  // picture (its block, or its snapshot tile) and fades out over 120 ms; a change during the fade swaps the target and
  // restarts it, never two fades stacked. Opacity only, so it stays with reduced motion.
  const [out, setOut] = useState<{ key: number; change: TierChange; tile: string | null } | null>(null);
  const was = useRef<{ detail: Detail; tile: string | null }>({ detail, tile: snap });
  useLayoutEffect(() => {
    const prev = was.current;
    was.current = { detail, tile: snap };
    const change = tierChange(prev.detail, detail);
    if (!change || f.draft) return;
    setOut((o) => ({ key: (o?.key ?? 0) + 1, change, tile: prev.tile }));
  }, [detail, snap, f.draft]);
  return (
    <div ref={box} className={`${draft ? "ed-frame ed-draft" : "ed-frame"}${status ? ` ${status}` : ""}`} data-detail={detail} data-testid="editor-frame-body">
      {asks && <ExampleAsk frame={f} />}
      {detail === "block" && failed && <div className="ed-frame-note">This page came up empty. Open it to check</div>}
      {snapSkeleton && <FrameSkeleton opening={live} />}
      {snap && (
        <img
          ref={snapImg}
          className="ed-snap ed-snap--tile"
          src={snap}
          data-pending={pending && snapLate.elapsed >= SKELETON_MS ? "" : undefined}
          alt=""
          draggable={false}
          decoding="async"
          data-testid="editor-snapshot"
          onError={(e) => (e.currentTarget.style.display = "none")}
          onLoad={(e) => {
            e.currentTarget.style.display = "";
            if (e.currentTarget.naturalWidth > 0) setSettledSnap(e.currentTarget.currentSrc || snap);
          }}
        />
      )}
      {live && f.src && (
        <LiveApp
          key={f.src}
          frame={f}
          src={f.src}
          snapshot={!!snap}
          covered={!!held}
          onPaint={() => {
            markPainted();
            // Off the skeleton once the app has crossfaded in over it.
            const src = f.src ?? null;
            setTimeout(() => setAppIn(src), CROSSFADE_MS);
          }}
        />
      )}
      {held && <LiveApp key={held} frame={f} src={held} snapshot held onPaint={() => undefined} />}
      {live && !cover && <PageComing frame={f} moving={!!held} />}
      {f.src && !asks && <SampleOffer frame={f} near={detail === "live"} />}
      {holdBanner && (
        <img
          className="ed-snap ed-snap--hold"
          src={holdBanner.url}
          alt=""
          aria-hidden="true"
          draggable={false}
          data-testid="editor-frame-hold"
          data-state={holdBanner.closing ? "closing" : "open"}
          onTransitionEnd={() => {
            if (holdBanner.closing) setHoldBanner(null);
          }}
        />
      )}
      {cover && !kept && !holdBanner && (
        <div className="ed-cover">
          <FrameSkeleton opening={false} />
        </div>
      )}
      {cover === "updating" && opened && !agentHere && (
        <div className="v-fstat ed-updating" role="status" data-testid="editor-frame-updating">
          Updating the page…
        </div>
      )}
      {skeletons.map((s) => (
        <div
          key={s.key}
          className="ed-run-skel"
          data-testid="run-skeleton"
          data-fill={s.fill ? "" : undefined}
          aria-hidden="true"
          style={s.fill ? { inset: 0 } : { transform: `translate(${s.x}px, ${s.y}px)`, width: s.width, height: s.height }}
        />
      ))}
      {ripples.map((r) => (
        <div
          key={r.key}
          className="ed-run-ripple"
          data-testid="run-ripple"
          aria-hidden="true"
          style={{ left: r.x, top: r.y, width: r.width, height: r.height, animationDelay: `${r.delayMs ?? 0}ms` }}
        />
      ))}
      {out?.tile && (
        <div
          key={out.key}
          className="ed-tier-out"
          aria-hidden="true"
          data-from={out.change.from}
          data-testid="editor-frame-tier-out"
          onAnimationEnd={() => setOut((o) => (o?.key === out.key ? null : o))}
        >
          <img className="ed-snap" src={out.tile} alt="" draggable={false} />
        </div>
      )}
      {detail !== "block" && <FrameStatus frame={f} />}
      {missing && (
        <div className="v-fstat ed-foot" role="note" data-testid="editor-frame-missing">
          <b>Page not found</b>
          <span>Your app has nothing at {f.route}</span>
        </div>
      )}
      {crashed && (
        <div className="v-fstat ed-foot" role="note" data-testid="editor-frame-broken">
          <b>This page has an error</b>
          <span>Open it to see why</span>
        </div>
      )}
    </div>
  );
});

/** Long enough that a page which takes a change at once says nothing. */
const COMING_MS = 600;

/** The change is in the code and the page does not show it yet: the app is building it, or starting in a new design (`moving`). */
function PageComing({ frame: f, moving }: { frame: Frame; moving: boolean }) {
  const opened = useView((s) => s.focusedFrame === f.id);
  const coming = useSession((s) => s.saving === "page");
  const waits = moving || (opened && coming);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waits) return setLate(false);
    const t = setTimeout(() => setLate(true), COMING_MS);
    return () => clearTimeout(t);
  }, [waits]);
  return waits && late ? (
    <div className="ed-coming" role="status" data-testid="editor-frame-coming">
      Updating the page…
    </div>
  ) : null;
}

/** A route with parameters (`/invoices/:id`) has no page to load until it has an example: a quiet line, and the question once it is opened. */
function ExampleAsk({ frame: f }: { frame: Frame }) {
  const opened = useView((s) => s.focusedFrame === f.id);
  const { addPages } = useCommands();
  const [path, setPath] = useState("");
  const [wrong, setWrong] = useState(false);
  if (!opened || !addPages)
    return (
      <div className="ed-frame-note" data-testid="editor-frame-needs-example">
        Needs an example
      </div>
    );
  const hint = f.route
    .split("/")
    .map((s) => (/^[:*]/.test(s) ? "1" : s))
    .join("/");
  return (
    <form
      className="ed-frame-note"
      data-testid="editor-frame-needs-example"
      onSubmit={(e) => {
        e.preventDefault();
        const ok = path.startsWith("/") && !needsExample(path) && matchRoute(f.route, path);
        setWrong(!ok);
        if (ok) addPages([path]);
      }}
    >
      <label>
        Which page should <code>{f.route}</code> show?
        <input
          className="ip-kit-input"
          value={path}
          placeholder={hint}
          aria-invalid={wrong || undefined}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && e.currentTarget.blur()}
        />
      </label>
      <button type="submit" className="ip-kit-btn ip-kit-btn--sm">
        Show
      </button>
      {wrong && <span role="alert">Type an address like {hint}</span>}
    </form>
  );
}

/** How long an opened page may take before its skeleton says why. */
const STARTING_MS = 5000;

/**
 * The skeleton of a frame with nothing to show yet: the page's rough layout in the kit's skeleton bars, on paper. A page
 * being opened (`opening`) says in words what it is waiting for once that takes long.
 */
function FrameSkeleton({ opening }: { opening: boolean }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!opening) return setSlow(false);
    const t = setTimeout(() => setSlow(true), STARTING_MS);
    return () => clearTimeout(t);
  }, [opening]);
  return (
    <div className="ed-skel" data-testid="editor-frame-skeleton">
      <span className="k-skel ed-skel-side" />
      <span className="k-skel ed-skel-head" />
      <span className="k-skel ed-skel-body" />
      {slow && (
        <div className="ed-frame-note ed-skel-words" role="status">
          Starting this page. The first time can take a minute.
        </div>
      )}
    </div>
  );
}

/**
 * While `waiting`, how long it has waited, in steps the skeleton cares about (0, then SKELETON_MS once 300 ms have
 * passed); when it stops waiting after the skeleton showed, `fading` holds for CROSSFADE_MS so what loaded crossfades
 * in over the skeleton rather than over a bare frame.
 */
function useLateFlag(waiting: boolean): { elapsed: number; fading: boolean } {
  const [late, setLate] = useState(false);
  const [fading, setFading] = useState(false);
  useEffect(() => {
    if (waiting) {
      const t = setTimeout(() => setLate(true), SKELETON_MS);
      return () => clearTimeout(t);
    }
    if (!late) return;
    setLate(false);
    setFading(true);
  }, [waiting, late]);
  useEffect(() => {
    if (!fading) return;
    const t = setTimeout(() => setFading(false), CROSSFADE_MS);
    return () => clearTimeout(t);
  }, [fading]);
  return { elapsed: waiting && late ? SKELETON_MS : 0, fading };
}

/** The same page on another app. */
function movedApp(from: string, to: string): boolean {
  const [a, b] = [new URL(from, location.href), new URL(to, location.href)];
  return a.origin !== b.origin && a.pathname + a.search === b.pathname + b.search;
}

/** How long a page has to ask for its data before it counts as one that asks for none. */
const REQUESTS_WAIT_MS = 1500;
/** How long a loaded page may take to say what it drew before it is shown anyway: a page with no stamps never says. */
const DRAW_WAIT_MS = 5000;
/** The request state the page's address forces (`__inspa_requests`, the overlay's requests.ts), if any. */
function forcedRequests(src: string): string | null {
  return /[?&]__inspa_requests=([a-z]+)/.exec(src)?.[1] ?? null;
}

/** The live app over the snapshot: hidden until it loads, then a 120 ms crossfade. A skeleton only after 300 ms. */
function LiveApp({
  frame: f,
  src,
  snapshot,
  held,
  covered,
  onPaint,
}: {
  frame: Frame;
  src: string;
  snapshot: boolean;
  /** The app the page was in before: only looked at. */
  held?: boolean;
  /** The app it takes over from is still shown over it. */
  covered?: boolean;
  onPaint: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [late, setLate] = useState(false);
  // The app has finished fading in: what was under it can go.
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const t = loaded ? setTimeout(() => setShown(true), CROSSFADE_MS) : setTimeout(() => setLate(true), SKELETON_MS);
    return () => clearTimeout(t);
  }, [loaded]);
  // From 300 ms while it loads (`late` is only set before the load), and kept under the app while it fades in.
  const ref = useRef<HTMLIFrameElement>(null);
  // FR-10: the replay failed ("unreachable"): say so, with Re-record.
  const [lost, setLost] = useState(false);
  // A pinned state (FR-10): once the app says it is ready, ask it to open what the recipe says (inspa:restore-state).
  useEffect(() => {
    if (f.recipe === undefined) return;
    const on = (e: MessageEvent) => {
      const m = e.data as { type?: unknown } | null;
      if (e.source !== ref.current?.contentWindow) return;
      if (m?.type === "inspa:ready") {
        setLost(false);
        ref.current?.contentWindow?.postMessage({ type: "inspa:restore-state", version: 1, id: `restore-${f.id}`, recipe: f.recipe }, "*");
      } else if (m?.type === "inspa:state-restored" && (m as { ok?: unknown }).ok === false) setLost(true);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [f.id, f.recipe]);
  // An undo or redo while the page is on its way: it may have been sent the code from before, and it can't hear of the
  // change until its scripts run. It would show what was undone from then on, so it is loaded again before it is shown.
  const outdated = useRef(false);
  const [again, setAgain] = useState(0);
  const appears = () => {
    if (outdated.current) {
      outdated.current = false;
      setLanded(false);
      return setAgain((n) => n + 1);
    }
    setLoaded(true);
    onPaint();
  };
  const appear = useRef(appears);
  appear.current = appears;
  // The page is there once it says what it drew: its `load` waits for every image and script, however slow or stuck.
  useEffect(() => {
    if (loaded) return;
    const on = (e: MessageEvent) => {
      if (e.source && e.source === ref.current?.contentWindow && (e.data as { type?: unknown } | null)?.type === "inspa:page-srcs") appear.current();
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [loaded]);
  useEffect(() => {
    if (loaded) return;
    const on = () => {
      outdated.current = true;
    };
    window.addEventListener(HISTORY_MOVED_EVENT, on);
    return () => window.removeEventListener(HISTORY_MOVED_EVENT, on);
  }, [loaded]);
  // Under the page it takes over from it has time to draw: many load first and draw a second later, white until then.
  const [landed, setLanded] = useState(false);
  useEffect(() => {
    if (!landed || loaded) return;
    const t = setTimeout(() => appear.current(), DRAW_WAIT_MS);
    return () => clearTimeout(t);
  }, [landed, loaded]);
  // A forced Loading or Error shows only where the page made a request it could hold or fail.
  const forced = forcedRequests(src);
  const [caught, setCaught] = useState(false);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!forced) return;
    const on = (e: MessageEvent) => {
      const m = e.data as { type?: unknown; caught?: unknown } | null;
      if (e.source === ref.current?.contentWindow && m?.type === "inspa:requests" && typeof m.caught === "number" && m.caught > 0) setCaught(true);
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [forced]);
  useEffect(() => {
    if (!forced || !loaded) return;
    const t = setTimeout(() => setWaited(true), REQUESTS_WAIT_MS);
    return () => clearTimeout(t);
  }, [forced, loaded]);
  const skeleton = !shown && showSkeleton(late ? SKELETON_MS : 0, false, snapshot);
  // Re-record: select this frame and open it, so the designer opens the state again in it; the host's next
  // ⌘⇧S on this frame then replaces the pin's recipe (FR-10), never adding a pin.
  const rerecord = useFrameCommands().rerecordState;
  const look = useAppLook(f.id);
  const view = useViewApi();
  const startRerecord = () => {
    if (!rerecord) return;
    setLost(false);
    view.getState().setTool("move");
    view.getState().focusFrame(f.id);
    rerecord(f.id);
  };
  return (
    <>
      {skeleton && <FrameSkeleton opening />}
      <iframe
        key={again}
        ref={ref}
        name={look.name}
        style={{ colorScheme: look.colorScheme }}
        className={held ? "ed-held" : "ed-app"}
        aria-hidden={held || undefined}
        src={src}
        title={`Screen ${f.name}`}
        tabIndex={-1}
        width={f.w}
        height={f.h}
        data-loaded={loaded ? "" : undefined}
        onLoad={covered ? () => setLanded(true) : appears}
      />
      {forced && !held && waited && !caught && (
        <div className="v-fstat ed-head" role="note" data-testid="editor-frame-same">
          <b>Looks the same as normal</b>
          <span>Nothing this page loads could be {forced === "loading" ? "held back" : "made to fail"}</span>
        </div>
      )}
      {lost && f.recipe !== undefined && (
        <div className="v-fstat" role="alert" data-testid="editor-frame-unreachable">
          <b>Couldn't reach this state</b>
          <span>The screen changed since it was pinned. Open the state again in this frame, then pin it.</span>
          <div className="a">
            <button
              type="button"
              className="p"
              aria-disabled={rerecord ? undefined : true}
              title={rerecord ? undefined : COMING_SOON}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={startRerecord}
            >
              Re-record
            </button>
          </div>
        </div>
      )}
    </>
  );
}
