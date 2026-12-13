/**
 * The rail and the panel it opens (master doc › Canvas screens › V3-06 Left sidebar, which replaces E08 PN-1 and
 * PN-2; E14 System, SY-1 and SY-2). ONE island (`editor-side`) on the left edge, 12 px from the left, from 64 px down
 * to 12 px from the bottom: the 44 px rail of six 32 px buttons (Screens, Flows, Layers, Library, Checks, Decisions;
 * a draft shows Pages, Flows, Layers, Library and Decisions) and, beside it after a 1 px hairline, the open panel, one at
 * a time. ⌘1 to ⌘6 toggle each one and `\` closes it (panelKeys.ts). Comments is a Cloud extension: its rail slot
 * (RailSlotButton) is the only way in. It is the "Panels" landmark, after the islands in the document (SY-2's F6
 * order: islands, rail panel, canvas, inspector, composer).
 *
 * The panel (V3-06 › Anatomy) is 248 px wide, 220 to 360 by dragging its edge (a soft detent at 248) or with the arrow
 * keys on it, remembered per person. Opening grows the island out of the rail by clip-path on the glide spring and
 * closing pulls it back (useSideMorph: MO-LS-1, 2); switching panels keeps the shape, the content rises in again and
 * one marker glides between the rail's buttons (MO-LS-3). Each panel has an empty, a loading and an error state: the
 * error state is a boundary round the panel's body, with Try again.
 *
 * Screens (PN-3, ScreensPanel.tsx), Flows (FR-14, FlowsPanel.tsx), Layers (PN-4, ../layers/LayersPanel.tsx), Library
 * (PN-5 to PN-7), Checks (PN-8) and Decisions (PN-10, DecisionsPanel.tsx) are each a body of their own file. When a
 * panel opens over the selected frame, the camera eases the frame clear (E02 Geometry, MO-LS-4).
 *
 * State is the panel store (store.ts), joined to the view store; ⌘\ (view.chromeHidden) hides the rail with the rest
 * of the chrome.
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
import { EditorContext, useView, useViewApi } from "../stores.js";
import { glideTo } from "../surfaces/useGlidePill.js";
import { tip } from "../surfaces/tips.js";
import type { Depth } from "../session.js";
import { createPanelCamera, type PanelCamera } from "./flights.js";
import { clearOfPanelAll, frameBox, panelRight } from "./geometry.js";
import { SAFE_MARGIN, shiftKeepingRoom } from "../camera.js";
import { canvasSafeArea } from "../canvasCamera.js";
import { PanelGlyph } from "./icons.js";
import { canvasSize, PanelHeader } from "./PanelHeader.js";
import { usePanelKeys } from "./panelKeys.js";
import { isTextField } from "../keys.js";
import { LayersPanel } from "../layers/LayersPanel.js";
import { linkPanels } from "./panelLink.js";
import { checksTotal, railCounts } from "./counts.js";
import { useBackgroundChecks } from "./backgroundChecks.js";
import { useDismissed } from "./dismissed.js";
import { ScreensPanel } from "./ScreensPanel.js";
import { FlowsPanel } from "./FlowsPanel.js";
import { ChecksPanel } from "./ChecksPanel.js";
import { DecisionsPanel } from "./DecisionsPanel.js";
import { LibraryPanel } from "./LibraryPanel.js";
import { showsRejected } from "./screens.js";
import { RailSlotButton, RailSlotPanel } from "../cloud/SlotHosts.js";
import { RollingCount } from "../ProjectIsland.js";
import { createPanelStore, PANEL_MAX, PANEL_MIN, PANEL_WIDTH, panelDef, panelLabel, panelsFor, snapWidth, type PanelId, type PanelStore } from "./store.js";

/** The panel's element id, for the rail buttons' aria-controls. */
export const PANEL_ELEMENT_ID = "ed-panel";
/** How long a closing panel stays mounted: its 120 ms liquid exit, and a little more. */
export const EXIT_MS = dur.glide + 40;
/** One arrow press on the edge; with Shift, four. */
export const EDGE_STEP = 8;

export function Rail() {
  const view = useViewApi();
  const doc = useContext(EditorContext)!.doc;
  const ref = useRef<HTMLElement>(null);
  const [store] = useState(() => createPanelStore(view));
  const [camera] = useState(() => createPanelCamera(view, () => canvasSize(ref.current)));
  useEffect(() => () => camera.stop(), [camera]);
  // The open panel survives a reload (this browser's localStorage).
  useEffect(() => {
    try {
      const id = localStorage.getItem("inspa:open-panel");
      if (id) store.getState().setOpen(id as PanelId);
    } catch {
      // No storage: the rail starts closed.
    }
    const offPanel = store.subscribe((s, prev) => {
      if (s.open === prev.open) return;
      try {
        if (s.open) localStorage.setItem("inspa:open-panel", s.open);
        // A panel the fold order put away is still the person's open panel.
        else if (!s.folded) localStorage.removeItem("inspa:open-panel");
      } catch {
        // Private window.
      }
    });
    return () => offPanel();
  }, [store, view]);
  usePanelKeys(store, view);
  const commands = useContext(EditorContext)!.commands;
  const commandsRef = useRef(commands);
  commandsRef.current = commands;
  // C: show or hide the comments on the canvas (a plain toggle; a new one is made from the selected object).
  // The composer's Comment button calls the same action through railCounts.startComment.
  useEffect(() => {
    const start = () => view.getState().toggleComments();
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.code !== "KeyC" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || isTextField(e.target)) return;
      if (!commandsRef.current.panels?.addNote) return;
      e.preventDefault();
      start();
    };
    document.addEventListener("keydown", onKey);
    railCounts.getState().setStartComment(commands.panels?.addNote ? start : null);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (railCounts.getState().startComment === start) railCounts.getState().setStartComment(null);
    };
  }, [store, view, commands]);
  // The selection chip (OV-3) opens Layers through this link.
  useEffect(() => linkPanels(view, store), [view, store]);

  // RN-8: the Screens filter decides whether the options that lost a pick are on the canvas; the host draws them.
  useEffect(
    () =>
      store.subscribe((s, prev) => {
        if (showsRejected(s.screensFilter) !== showsRejected(prev.screensFilter)) commandsRef.current.showRejected?.(showsRejected(s.screensFilter));
      }),
    [store],
  );
  const counts = useStore(railCounts, (s) => s);
  const dismissed = useDismissed();
  // The comments badge is known before the panel is first opened.
  useEffect(() => {
    commands.panels?.loadNotes?.().then(
      (notes) => railCounts.getState().setComments(notes.filter((n) => !n.resolved).length),
      () => undefined,
    );
  }, [commands]);
  const open = useStore(store, (s) => s.open);
  const folded = useStore(store, (s) => (s.open ? null : s.folded));
  useBackgroundChecks(open);
  const width = useStore(store, (s) => s.width);
  const depth = useView((s) => s.depth);
  const hidden = useView((s) => s.chromeHidden);
  const { shown, closing } = usePanelPresence(open);
  // The Cloud bundle's panel (SY-8): one panel open at a time, so opening one of the editor's closes it.
  const [cloudOpen, setCloudOpen] = useState(false);
  useEffect(() => {
    if (open) setCloudOpen(false);
  }, [open]);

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
        {panelsFor(depth).map((p) => {
          const label = panelLabel(p, depth);
          const on = open === p.id;
          const n = p.id === "checks" ? checksTotal(counts.checksBy, dismissed) : null;
          return (
            <button
              key={p.id}
              type="button"
              className="v-ib"
              aria-label={n ? `${label}, ${n} ${n === 1 ? "issue" : "issues"}` : label}
              {...tip(label, `⌘${p.key}`, "right")}
              aria-keyshortcuts={`Meta+${p.key} Control+${p.key}`}
              aria-pressed={on}
              aria-expanded={on}
              aria-controls={on ? PANEL_ELEMENT_ID : undefined}
              data-testid={`rail-${p.id}`}
              onClick={() => store.getState().toggle(p.id)}
            >
              <PanelGlyph id={p.id} />
              {n ? (
                <span className="v-count v-count--ink">
                  {/* MO-LS-12: the count rolls when a finding is fixed or dismissed (MO-ISL-6). */}
                  <RollingCount value={n} testId={`rail-${p.id}-count`} />
                </span>
              ) : null}
            </button>
          );
        })}
        {/* SY-8: the Cloud bundle's rail button, after the editor's own so nothing moves when it comes or goes (#953). */}
        <RailSlotButton
          open={cloudOpen}
          onToggle={() => {
            if (!cloudOpen) store.getState().close();
            setCloudOpen(!cloudOpen);
          }}
        />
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
        {shown && <PanelFrame id={shown} closing={closing} width={width} depth={depth} store={store} camera={camera} />}
      </div>
      {/* V3-12 › Announcements: the fold says what it did and how to undo it. */}
      <span className="ed-sr" role="status" aria-live="polite" data-testid="rail-fold-note">
        {folded ? `${panelLabel(panelDef(folded), depth)} panel hidden to make room. Close the inspector to bring it back.` : ""}
      </span>
      <RailSlotPanel open={cloudOpen && !open} />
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
      running.reverse();
      setState(opening ? "opening" : "closing");
      return;
    }
    anim.current?.cancel();
    let a: Animation;
    if (reduce) {
      const pan = el.querySelector<HTMLElement>(".v-pan");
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
        duration: dur.glide,
        easing: GLIDE,
        fill: "both",
      });
    }
    anim.current = a;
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
  closing,
  width,
  depth,
  store,
  camera,
}: {
  id: PanelId;
  closing: boolean;
  width: number;
  depth: Depth;
  store: PanelStore;
  camera: PanelCamera;
}) {
  // The island's clip reveals it (useSideMorph); its content rises in on each open and each switch (MO-LS-1, 3: the
  // shape leads, the content follows 40 ms later, editor's rail.css), keyed by the panel so a switch replays it.
  const title = panelLabel(panelDef(id), depth);
  const close = () => store.getState().close();
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.animate !== "function" || prefersReducedMotion()) return;
    for (const c of el.children) {
      if (!(c instanceof HTMLElement) || c.classList.contains("v-pan-edge")) continue;
      c.animate(
        [
          { opacity: 0, transform: "translateY(6px)" },
          { opacity: 1, transform: "none" },
        ],
        {
          duration: dur.glide,
          delay: 40,
          easing: GLIDE,
          fill: "backwards",
        },
      );
    }
  }, [id]);
  return (
    <section
      ref={ref}
      key={id}
      className="v-pan"
      id={PANEL_ELEMENT_ID}
      aria-label={title}
      data-testid="editor-panel"
      data-panel={id}
      inert={closing}
      style={{ ["--v-pan-w" as string]: `${width}px` }}
    >
      <PanelBoundary key={id} title={title} onClose={close}>
        {id === "screens" ? (
          <ScreensPanel title={title} simple={depth === "draft"} width={width} camera={camera} onClose={close} panels={store} />
        ) : id === "flows" ? (
          <FlowsPanel title={title} simple={depth === "draft"} width={width} camera={camera} onClose={close} />
        ) : id === "layers" ? (
          <LayersPanel title={title} onClose={close} />
        ) : id === "library" ? (
          <LibraryPanel title={title} onClose={close} />
        ) : id === "checks" ? (
          <ChecksPanel title={title} onClose={close} />
        ) : (
          <DecisionsPanel title={title} onClose={close} />
        )}
      </PanelBoundary>
      <PanelEdge store={store} width={width} />
    </section>
  );
}

/** The error state every panel has: a panel's body that throws shows why, with Try again, and the rest keeps working. */
class PanelBoundary extends Component<{ title: string; onClose: () => void; children: ReactNode }, { error: Error | null }> {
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
        <PanelHeader title={this.props.title} onClose={this.props.onClose} />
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
    // V3-06 MO-LS-14: let go within 8 px of 248 and it lands on 248 (the soft detent).
    store.getState().setWidth(snapWidth(store.getState().width));
  };
  // ← → by 8 (Shift: 32), Home resets 248 (V3-06 › Keys), End is the widest.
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
