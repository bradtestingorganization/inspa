/**
 * The left panel: one island on the left edge, 12 px in and from under the top bar to 12 px from the bottom. A 44 px
 * column of buttons and, beside it, the open part, one at a time. Frames and Library say what the canvas shows; under
 * the line, Chat, History and Context open here, and Settings is at the bottom. ⌘1 to ⌘5 press them and
 * `\` closes the panel (panelKeys.ts). Its edge drags; the width is remembered.
 *
 * Opening grows the island out of the buttons by clip-path on the glide spring and closing pulls it back
 * (useSideMorph); switching keeps the shape, the content rises in again and one marker glides between the buttons. Each
 * part has an error state: a boundary round its body, with Try again. When the panel opens over the selected frame, the
 * camera eases the frame clear. Chat stays mounted while another part shows, so a half-written message is never lost.
 *
 * State is the panel store (store.ts), joined to the view store; ⌘\ (view.chromeHidden) hides it with the rest.
 */
import { dur, prefersReducedMotion, springLinear, springs } from "@inspa/kit/motion";
import {
  Component,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ErrorInfo,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useStore } from "zustand";
import "@inspa/kit/shell.css";
import "@inspa/kit/menu.css";
import "@inspa/kit/rail.css";
import "./rail.css";
import { EditorContext, useCommands, useView, useViewApi } from "../stores.js";
import { glideTo } from "../surfaces/useGlidePill.js";
import { tip } from "../surfaces/tips.js";
import { opensComposer } from "../composer/attach.js";
import { can } from "../people/roles.js";
import { useRole } from "../people/useRole.js";
import { createPanelCamera } from "./flights.js";
import { clearOfPanelAll, frameBox, panelRight, RAIL_LEFT, RAIL_WIDTH } from "./geometry.js";
import { SAFE_MARGIN, shiftKeepingRoom } from "../camera.js";
import { canvasSafeArea } from "../canvasCamera.js";
import { PanelGlyph, SettingsGlyph } from "./icons.js";
import { canvasSize, PanelHeader } from "./PanelHeader.js";
import { usePanelKeys } from "./panelKeys.js";
import { linkPanels } from "./panelLink.js";
import { InsertPanel } from "./InsertPanel.js";
import { ChatPanel } from "./ChatPanel.js";
import { ContextPanel } from "../context/ContextPanel.js";
import { HistoryPanel } from "../history/HistoryPanel.js";
import type { RunsHost } from "../runs/cards.js";
import type { SnapshotSource } from "../snapshots.js";
import { useLibraryApi } from "../system/libraryView.js";
import { CANVASES, createPanelStore, PANEL_MAX, PANEL_MIN, PANEL_WIDTH, PANELS, panelDef, snapWidth, type PanelId, type PanelStore } from "./store.js";

/** The panel's element id, for the rail buttons' aria-controls. */
export const PANEL_ELEMENT_ID = "ed-panel";
/** How long a closing panel stays mounted: its clip closing, and a little more. */
export const EXIT_MS = dur[2] + 40;
/** One arrow press on the edge; with Shift, four. */
export const EDGE_STEP = 8;

export function Rail({ runs, snapshots }: { runs?: RunsHost; snapshots?: SnapshotSource }) {
  const view = useViewApi();
  const doc = useContext(EditorContext)!.doc;
  const ref = useRef<HTMLElement>(null);
  const [store] = useState(() => createPanelStore(view));
  const [camera] = useState(() => createPanelCamera(view, () => canvasSize(ref.current)));
  useEffect(() => () => camera.stop(), [camera]);
  usePanelKeys(store, view);
  // The selection chip (OV-3) opens Layers through this link.
  useEffect(() => linkPanels(view, store), [view, store]);
  const canAsk = !!runs && can(useRole(), "prompt");
  useEffect(() => (canAsk ? opensComposer(() => store.getState().setOpen("chat")) : undefined), [canAsk, store]);

  const open = useStore(store, (s) => s.open);
  const folded = useStore(store, (s) => (s.open ? null : s.folded));
  const width = useStore(store, (s) => s.width);
  const canvas = useView((s) => s.canvas);
  const library = useLibraryApi();
  const { library: hasLibrary, context: hasContext } = useCommands();
  const hidden = useView((s) => s.chromeHidden);
  const { shown, closing } = usePanelPresence(open);

  // E02 Geometry: "Selection never under chrome. When a panel opens over it, the camera eases it clear."
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (!s.open || prev.open) return;
        const v = view.getState();
        // Every selected frame, not only the first (#1157): the canvas yields when any of them is covered.
        const ids = new Set(v.selection);
        if (v.selected) ids.add(v.selected);
        const frames = doc.getState().frames.filter((f) => ids.has(f.id));
        if (!frames.length) return;
        const { w, h } = canvasSize(ref.current);
        const to = clearOfPanelAll(v.camera, frames, w, h, s.width);
        if (!to) return;
        // MO-CV-3 (#1157): the shift must not carry the other whole frames under the chrome on the far side (the
        // inspector, already open). The canvas's safe area is still the one before this opening (the panel mounts on
        // the next render); the panel's edge plus the margin is the new left.
        const canvas = (ref.current?.closest(".ed") ?? document).querySelector<HTMLElement>('[data-testid="editor-canvas"]');
        if (!canvas) return camera.shift(to);
        const prevSafe = canvasSafeArea(canvas);
        const nextSafe = { ...prevSafe, left: Math.max(prevSafe.left, panelRight(s.width) + SAFE_MARGIN) };
        camera.shift(shiftKeepingRoom(v.camera, to, doc.getState().frames, frames.map(frameBox), prevSafe, nextSafe, w, h));
      }),
    [store, view, doc, camera],
  );

  // Focus never stays on a hidden rail.
  useEffect(() => {
    if (!hidden) return;
    const a = document.activeElement;
    if (a instanceof HTMLElement && ref.current?.contains(a)) a.blur();
  }, [hidden]);

  // The tool bar and anything else centred in the free canvas read the panel's right edge from here.
  useLayoutEffect(() => {
    ref.current?.closest<HTMLElement>(".ed")?.style.setProperty("--ed-side", `${open ? panelRight(width) : RAIL_LEFT + RAIL_WIDTH}px`);
  }, [open, width]);

  const sideState = useSideMorph(ref, shown, closing, width);
  const railRef = useRef<HTMLDivElement>(null);
  const marker = useRef<HTMLSpanElement>(null);
  useRailMarker(railRef, marker, open);
  return (
    <nav
      ref={ref}
      className="v-dock ed-rail ed-side"
      aria-label="Panels"
      data-region="panels"
      data-testid="editor-side"
      data-open={shown ? "" : undefined}
      data-panel={shown ?? undefined}
      data-state={sideState}
      data-motion={prefersReducedMotion() ? "fade" : "glide"}
      data-hidden={hidden ? "" : undefined}
      inert={hidden}
    >
      <div
        ref={railRef}
        className="v-railcol"
        role="toolbar"
        aria-orientation="vertical"
        aria-label="Panel buttons"
        data-testid="editor-rail"
        data-state={hidden ? "closed" : "open"}
        data-hidden={hidden ? "" : undefined}
        inert={hidden}
        onKeyDown={onRailKey}
      >
        {/* M7: one marker carries the open panel's fill between the buttons (V3-06 › Rail). */}
        <span ref={marker} className="ed-rail-hl" data-glide="rail-active" aria-hidden="true" />
        {CANVASES.filter((c) => c.id === "frames" || hasLibrary).map((c) => (
          <button
            key={c.id}
            type="button"
            className="v-ib ed-rail-canvas"
            aria-label={c.label}
            {...tip(c.label, `⌘${c.key}`, "right")}
            aria-keyshortcuts={`Meta+${c.key} Control+${c.key}`}
            aria-pressed={canvas === c.id}
            data-testid={`rail-${c.id}`}
            onClick={() => {
              // Pressed again, the library goes back to all of it.
              if (c.id === "library" && canvas === "library") library.getState().go({ at: "everything" });
              view.getState().setCanvas(c.id);
            }}
          >
            <PanelGlyph id={c.id} />
          </button>
        ))}
        <i className="ed-rail-line" aria-hidden="true" />
        {PANELS.filter((p) => p.id !== "context" || hasContext).map((p) => {
          const on = open === p.id;
          return (
            <button
              key={p.id}
              type="button"
              className="v-ib"
              aria-label={p.label}
              {...tip(p.label, `⌘${p.key}`, "right")}
              aria-keyshortcuts={`Meta+${p.key} Control+${p.key}`}
              aria-pressed={on}
              aria-expanded={on}
              aria-controls={on ? PANEL_ELEMENT_ID : undefined}
              data-testid={`rail-${p.id}`}
              onClick={() => store.getState().toggle(p.id)}
            >
              <PanelGlyph id={p.id as Exclude<PanelId, "insert">} />
            </button>
          );
        })}
        <button
          type="button"
          className="v-ib ed-rail-end"
          aria-label="Settings"
          {...tip("Settings", "⌘,", "right")}
          data-testid="rail-settings"
          onClick={() => view.getState().openSheet("settings")}
        >
          <SettingsGlyph />
        </button>
      </div>
      {/* V3-12 DOM contract: the island's panel part, with data-folded-by while the fold order has put it away. It lays
          out as its panel alone (display: contents), so the panel still sits right after the rail. */}
      <div
        className="ed-rail-panel"
        data-testid="rail-panel"
        data-state={open ? "open" : "closed"}
        data-panel={open ?? folded ?? undefined}
        data-folded-by={folded ? "inspector" : undefined}
      >
        <PanelFrame id="chat" hidden={shown !== "chat"} closing={closing} width={width} store={store}>
          <ChatPanel {...(runs ? { runs } : {})} {...(snapshots ? { snapshots } : {})} />
        </PanelFrame>
        {shown && shown !== "chat" && (
          <PanelFrame key={shown} id={shown} closing={closing} width={width} store={store}>
            {shown === "history" ? <HistoryPanel /> : shown === "context" ? <ContextPanel /> : <InsertPanel />}
          </PanelFrame>
        )}
      </div>
      {/* V3-12 › Announcements: the fold says what it did and how to undo it. */}
      <span className="ed-sr" role="status" aria-live="polite" data-testid="rail-fold-note">
        {folded ? `${panelDef(folded).label} panel hidden to make room. Close the inspector to bring it back.` : ""}
      </span>
    </nav>
  );
}

/** The island's corner radius, kept by the clip while it grows and shrinks (V3-06 › Anatomy, radius 14). */
const SIDE_RADIUS = 14;
const clipFor = (right: number, bottom: number) => `inset(0px ${right}px ${bottom}px 0px round ${SIDE_RADIUS}px)`;

/**
 * MO-LS-1, MO-LS-2 (V3-06 › Motion; V3-01 morph on glide): the rail and its panel are one island. Opening lays the
 * panel out at full width and reveals it with a clip-path that runs from the rail's edge to the panel's on the glide
 * spring (a Web Animation, so its easing is --spring-glide's linear()); closing runs it back, and an interrupted one
 * reverses from where it is. Width is never animated. Switching panels keeps the shape (no clip runs). Reduced
 * motion: the panel fades in over 120 ms instead. Returns the island's data-state.
 */
function useSideMorph(ref: RefObject<HTMLElement | null>, shown: PanelId | null, closing: boolean, width: number): SideState {
  const [state, setState] = useState<SideState>(shown ? "open" : "closed");
  const anim = useRef<Animation | null>(null);
  const turned = useRef(false);
  const want = useRef<SideState>(shown ? "open" : "closed");
  const was = useRef<{ shown: boolean; closing: boolean }>({ shown: !!shown, closing });
  useLayoutEffect(() => {
    const el = ref.current;
    const prev = was.current;
    was.current = { shown: !!shown, closing };
    if (!el) return;
    const opening = !!shown && !closing && (!prev.shown || prev.closing);
    const leaving = !!shown && closing && !prev.closing;
    if (!opening && !leaving) {
      if (!shown) {
        // The panel is gone: the closed clip (held by fill) goes with it, so the rail shows whole.
        anim.current?.cancel();
        anim.current = null;
        setState("closed");
      }
      return;
    }
    const target: SideState = opening ? "open" : "closed";
    want.current = target;
    // No Web Animations here (a test DOM): it is simply there, or gone.
    if (typeof el.animate !== "function") return setState(target);
    const reduce = prefersReducedMotion();
    const running = anim.current && anim.current.playState === "running" ? anim.current : null;
    if (running) {
      // Interrupted: reverse from where it is, with the spring's own curve; its finish handler reads `want`.
      turned.current = !turned.current;
      const rate = Number(running.effect?.getTiming().duration) / (reduce ? dur.fade : opening ? dur.glide : dur[2]);
      running.updatePlaybackRate(turned.current ? -rate : rate);
      setState(opening ? "opening" : "closing");
      return;
    }
    anim.current?.cancel();
    let a: Animation;
    if (reduce) {
      const pan = el.querySelector<HTMLElement>(".v-pan:not([hidden])");
      a = (pan ?? el).animate([{ opacity: opening ? 0 : 1 }, { opacity: opening ? 1 : 0 }], { duration: dur.fade, easing: "linear", fill: "both" });
    } else {
      // The panel's width past the rail, and the island's height below the rail's own: the clip opens both, so the
      // rail stretches sideways and down into the panel (V3-06: "the rail grows into its panel").
      const right = width + 1;
      const rail = el.querySelector<HTMLElement>(".v-railcol");
      const bottom = Math.max(0, el.offsetHeight - (rail?.offsetHeight ?? el.offsetHeight));
      const shut = clipFor(right, bottom);
      const whole = clipFor(0, 0);
      a = el.animate([{ clipPath: opening ? shut : whole }, { clipPath: opening ? whole : shut }], {
        duration: opening ? dur.glide : dur[2],
        easing: GLIDE,
        fill: "both",
      });
    }
    anim.current = a;
    turned.current = false;
    setState(opening ? "opening" : "closing");
    a.finished.then(
      () => {
        if (anim.current !== a) return;
        setState(want.current);
        // Open: let the clip go, so the island draws its own corners and a resize isn't held by a stale clip.
        // Closed: the clip holds until the panel unmounts (above), or a reopen replaces it.
        if (want.current === "open") {
          anim.current = null;
          a.cancel();
        }
      },
      () => undefined,
    );
    // The width is read at the start only: a later resize doesn't re-run the morph.
  }, [ref, shown, closing]);
  return state;
}

type SideState = "opening" | "open" | "closing" | "closed";
const GLIDE = springLinear(springs.glide);

/**
 * M7 / MO-LS-3: one marker (`[data-glide=rail-active]`) carries the open panel's fill between the rail's buttons on
 * snap (liquid.glide); it fades out when no panel is open. Jumps under reduced motion (liquid's rule).
 */
function useRailMarker(rail: RefObject<HTMLElement | null>, marker: RefObject<HTMLElement | null>, open: PanelId | null): void {
  useLayoutEffect(() => {
    const m = marker.current;
    const btn = open ? rail.current?.querySelector<HTMLElement>(`[data-testid="rail-${open}"]`) : null;
    if (!m) return;
    if (!btn) {
      delete m.dataset.on;
      return;
    }
    // From no panel it appears in place; between panels it glides (MO-LS-3).
    glideTo(m, btn, m.dataset.on === undefined);
  }, [rail, marker, open]);
}

/** V3-06 › Keys: the rail is a toolbar; ↑ and ↓ move between its buttons. */
function onRailKey(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const buttons = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
  const at = buttons.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  e.preventDefault();
  buttons[(at + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
}

/**
 * The panel that is shown: the open one, or the one closing for EXIT_MS after it closed (so its exit can play).
 * Reopening while it closes keeps the same panel element, so nothing slides in again.
 */
function usePanelPresence(open: PanelId | null): {
  shown: PanelId | null;
  closing: boolean;
} {
  const [shown, setShown] = useState(open);
  if (open && open !== shown) setShown(open);
  useEffect(() => {
    if (open || !shown) return;
    const t = setTimeout(() => setShown(null), EXIT_MS);
    return () => clearTimeout(t);
  }, [open, shown]);
  return { shown: open ?? shown, closing: !open && !!shown };
}

function PanelFrame({
  id,
  hidden = false,
  closing,
  width,
  store,
  children,
}: {
  id: PanelId;
  /** Mounted but not shown (Chat behind another part). */
  hidden?: boolean;
  closing: boolean;
  width: number;
  store: PanelStore;
  children: ReactNode;
}) {
  // The island's clip reveals it (useSideMorph); its content rises in on each open and each switch (MO-LS-1, 3: the
  // shape leads, the content follows 40 ms later). A switch keeps the shape, so its content comes at once and the panel is never blank.
  const title = panelDef(id).label;
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (hidden || !el || typeof el.animate !== "function" || prefersReducedMotion()) return;
    const switched = el.closest<HTMLElement>(".ed-side")?.dataset.state === "open";
    for (const c of el.children) {
      if (!(c instanceof HTMLElement) || c.classList.contains("v-pan-edge")) continue;
      c.animate([switched ? { opacity: 0.4, transform: "none" } : { opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], {
        duration: switched ? dur.snap : dur.glide,
        delay: switched ? 0 : 40,
        easing: GLIDE,
        fill: "backwards",
      });
    }
  }, [hidden]);
  return (
    <section
      ref={ref}
      hidden={hidden}
      className="v-pan"
      id={hidden ? undefined : PANEL_ELEMENT_ID}
      aria-label={title}
      data-testid={hidden ? undefined : "editor-panel"}
      data-panel={id}
      inert={closing}
      style={{ ["--v-pan-w" as string]: `${width}px` }}
    >
      <PanelBoundary title={title}>{children}</PanelBoundary>
      <PanelEdge store={store} width={width} />
    </section>
  );
}

/** The error state every panel has: a panel's body that throws shows why, with Try again, and the rest keeps working. */
class PanelBoundary extends Component<{ title: string; children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`@inspa/editor: the ${this.props.title} panel failed`, error, info.componentStack);
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <>
        <PanelHeader title={this.props.title} />
        <div className="v-pstate v-pstate--err" role="alert" data-testid="editor-panel-error">
          <b>{this.props.title} didn't load</b>
          <code>{error.message || "Something went wrong"}</code>
          <button type="button" className="v-tb v-tb--fill" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </div>
      </>
    );
  }
}

/** PN-2: the drag edge, a separator: drag it, or Left and Right (Shift for more), Home and End. */
function PanelEdge({ store, width }: { store: PanelStore; width: number }) {
  const drag = useRef<{ id: number; x: number; w: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    drag.current = { id: e.pointerId, x: e.clientX, w: store.getState().width };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic pointer: moves still reach the edge while over it.
    }
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    store.getState().setWidth(d.w + (e.clientX - d.x));
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    // V3-06 MO-LS-14: let go near the default width and it lands on it.
    store.getState().setWidth(snapWidth(store.getState().width));
  };
  // ← → by 8 (Shift: 32), Home resets the default, End is the widest.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? EDGE_STEP * 4 : EDGE_STEP;
    const w = store.getState().width;
    const next = e.key === "ArrowLeft" ? w - step : e.key === "ArrowRight" ? w + step : e.key === "Home" ? PANEL_WIDTH : e.key === "End" ? PANEL_MAX : null;
    if (next === null) return;
    e.preventDefault();
    store.getState().setWidth(next);
  };
  return (
    <div
      className="v-pan-edge"
      role="separator"
      aria-orientation="vertical"
      aria-label="Panel width"
      aria-valuenow={width}
      aria-valuemin={PANEL_MIN}
      aria-valuemax={PANEL_MAX}
      tabIndex={0}
      data-dragging={dragging ? "" : undefined}
      data-testid="editor-panel-edge"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
    />
  );
}
