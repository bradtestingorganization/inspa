/**
 * The infinite canvas (master doc › E00 Editor overhaul, C03 Canvas): the whole window, under the islands. Each screen
 * is a free frame with a header (its name and route; a draft has a Draft badge instead of a route), and flow arrows
 * join a screen to the one a person goes to next. There are no screen groups: no sections, nothing to drag a frame
 * out of.
 *
 * The camera (the view store) is written to the DOM from a store subscription, never through React
 * (docs/polish.md): the world layer's transform, and `--k-zoom` / `--ed-px` / `--ed-chrome`, which keep hairlines,
 * the selection ring and the headers the same size on screen at any zoom. Only the zoom readout renders on a camera
 * change, and only when its rounded percentage does.
 *
 * Input (master doc › E03 Canvas, SH-1 and SH-2; docs/polish.md, "Wheel/pinch zoom: camera about the pointer,
 * direct"): the wheel pans, ⌘/Ctrl + wheel or a pinch (a ⌘-wheel in Chromium, gesture events in WebKit) zooms about
 * the pointer, 4% to 400%; Space-drag and a
 * middle-button drag pan. ⌘/Ctrl + = and − step through the presets (camera.ts), ⌘/Ctrl + 0 goes to 100%, ⇧1 fits
 * every frame, ⇧2 the selection, and F flies to the selected frame on spring.camera. Past the soft bounds (the
 * content box plus one window) the camera eases back once the pan ends. Any input stops a flight or an ease where it
 * is; reduced motion makes both a jump.
 *
 * On the empty canvas (SH-1): a click clears the selection (so does Escape), a drag marquee-selects the frames it
 * touches, a double-click does nothing, and a right-click opens the canvas menu. A press on a frame selects it. Frames
 * are shielded in this slice: the pointer and the wheel reach the canvas, not the app inside (picking inside a frame
 * comes with the inspector).
 *
 * The camera is this person's, saved per project in this browser (canvasCamera.ts), never in the canvas document.
 */
import { targetsNow } from "./present/targets.js";
import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { chromeScale, fitCamera, frameBounds, zoomAt, type Camera, type Frame } from "./doc.js";
import { ChromeNotice, useCheckInChromeCommand } from "./frames/ChromeNotice.js";
import { PinDialog, usePinKey } from "./frames/PinDialog.js";
import { PagesBar } from "./flow/PagesBar.js";
import { EmptyCanvas, useCanvasArrival } from "./EmptyCanvas.js";
import { CompareSlider } from "./surfaces/compare.js";
import { FrameBody, LodProvider, useLevelOfDetail } from "./FrameBody.js";
import { BuildBanner } from "./frames/BuildBanner.js";
import { Navigator } from "./Navigator.js";
import { OverlayLayer } from "./overlay/OverlayLayer.js";
import { overlayHandled } from "./overlay/selection.js";
import type { SnapshotSource } from "./snapshots.js";
import { useCommands, useDoc, useDocApi, useSession, useView, useViewApi } from "./stores.js";
import { emptyCanvasItems, registerMenu } from "./surfaces/menu.js";
import { openMenu as openSurfaceMenu } from "./surfaces/Surfaces.js";
import type { ViewStore } from "./view.js";
import { boxesInMarquee, gridSpacing, stepCamera, toCanvas, zoomCameraTo } from "./camera.js";
import { createCameraMotion, listenPinch, useCameraMemory, WHEEL_IDLE_MS, type CameraMotion } from "./canvasCamera.js";
import { isTextField } from "./keys.js";
import { PeerCursors } from "./PeerCursors.js";
import { CanvasDraw, refOf } from "./scene/CanvasDraw.js";
import { layersIn } from "./scene/draw.js";
import { canvasScene } from "./scene/canvasScene.js";
import { readScene } from "./scene/yscene.js";
import type { DrawnRef } from "./view.js";
import { CanvasLayerSlot } from "./cloud/SlotHosts.js";
import { FrameEdges } from "./frames/FrameEdges.js";
import { FrameHeader } from "./frames/FrameHeader.js";
import { ViewingCover } from "./history/ViewingCover.js";
import { Guides } from "./frames/Guides.js";
import { SpreadBracket } from "./frames/SpreadBracket.js";
import { ConnectorLayer } from "./flow/ConnectorLayer.js";
import { createConnectorZoom, type ConnectorZoom } from "./flow/connectorZoom.js";
import { addNote, stepNumbers } from "./flow/flows.js";
import { removeStep } from "./flow/removeStep.js";
import { toast } from "./surfaces/toasts.js";
import { focusNoteWhenDrawn, NotesLayer } from "./flow/NotesLayer.js";
import { FlowRecorder } from "./flow/FlowRecorder.js";
import { useArrange } from "./flow/useArrange.js";
import { registerCommand } from "./composer/commands.js";
import { useFrameCommands } from "./frames/facts.js";

/** A press that moves less than this is a click (select), not a pan or a marquee. */
const CLICK_SLOP = 4;
/** Zooms this close (relative) draw the connectors the same: a settled zoom that moved less is not written again. */
const SAME_ZOOM = 1e-3;

export function Canvas({ snapshots }: { snapshots?: SnapshotSource }) {
  const view = useViewApi();
  const docApi = useDocApi();
  const frameCommands = useFrameCommands();
  const frames = useDoc((s) => s.frames);
  const arrows = useDoc((s) => s.arrows);
  const loaded = useDoc((s) => s.loaded);
  // The picked flow (E05 FR-14): the other frames dim to 30% and its steps get ink numbers.
  const flows = useDoc((s) => s.flows);
  const pickedId = useView((s) => s.flow);
  const nums = useMemo(() => stepNumbers(flows.find((f) => f.id === pickedId) ?? null), [flows, pickedId]);
  const project = useSession((s) => s.project);
  const root = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const marquee = useRef<HTMLDivElement>(null);
  // The frames as the input handlers read them (the marquee, ⇧2, F, the soft bounds), without re-binding per change.
  const framesRef = useRef(frames);
  framesRef.current = frames;
  // Whether the person has moved the camera since the editor opened: a saved camera is restored only before that.
  const touched = useRef(false);
  const wasTouched = useCallback(() => touched.current, []);

  const connectorZoom = useMemo(() => createConnectorZoom(view.getState().camera.zoom), [view]);
  useCameraWriter(view, root, world, connectorZoom);
  useCameraMemory(view, project, wasTouched);
  const motion = useMemo(
    () =>
      createCameraMotion(
        view,
        () => ({ w: root.current?.clientWidth ?? 0, h: root.current?.clientHeight ?? 0 }),
        () => frameBounds(framesRef.current),
        (flying) => {
          const el = root.current;
          if (!el) return;
          if (flying) el.dataset.flying = "";
          else delete el.dataset.flying;
        },
      ),
    [view],
  );
  useEffect(() => () => motion.stop(), [motion]);
  // Level of detail (SH-3, lod.ts): which frames are blocks, snapshots or live, from the camera subscription.
  const lod = useLevelOfDetail(root, snapshots);

  const fit = useCallback(() => {
    const el = root.current;
    if (!el) return;
    view.getState().setCamera(fitCamera(frames, el.clientWidth, el.clientHeight));
  }, [frames, view]);
  // The person moved the camera from an island (the navigator, its zoom menu, the minimap) or the canvas menu: that
  // is input, so it stops a flight or an ease where it is (SH-2), and a saved camera is no longer restored over it.
  const personInput = useCallback(() => {
    motion.stop();
    touched.current = true;
  }, [motion]);
  /** A navigator zoom landed: ease back inside the soft bounds, as after a key zoom (SH-2). */
  const settle = useCallback(() => motion.settle(), [motion]);
  const personFit = useCallback(() => {
    personInput();
    fit();
  }, [personInput, fit]);
  const openCanvasMenu = useCallback((at: { x: number; y: number }) => openSurfaceMenu("canvas", at.x, at.y), []);
  // Where the pointer last was over the canvas, in canvas px: N and the menu's Add a note put a note there (FR-16).
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const commands = useCommands();
  const placeNote = useMemo(() => {
    const add = commands.addNote;
    if (!add) return undefined;
    return () => {
      const el = root.current;
      const cam = view.getState().camera;
      const at = pointer.current ?? (el ? toCanvas(cam, el.clientWidth / 2, el.clientHeight / 2) : { x: 0, y: 0 });
      const id = `note-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      // The new note takes the keyboard as soon as React draws it, so the keys typed after N land in it.
      focusNoteWhenDrawn(id);
      add(addNote(id, { x: Math.round(at.x), y: Math.round(at.y) }, framesRef.current));
    };
  }, [commands, view]);

  // The frames' first arrival fits them in the window, once: after that the camera is the person's.
  useEffect(() => {
    if (!loaded || !frames.length || view.getState().placed) return;
    fit();
  }, [loaded, frames, fit, view]);

  usePinKey();
  const fitKey = useDoc((s) => s.pages.fit ?? 0);
  useEffect(() => {
    if (fitKey && !touched.current) fit();
  }, [fitKey, fit]);

  // The empty canvas's menu (E12 SF-3): only what the canvas can do so far; the rest arrives with its slice. Fit all
  // from the menu is the person's input, like the navigator's (SH-2).
  // Show connectors is ⇧C; Show hidden connectors brings back the ones hidden from a connector's popover (E05).
  // Arrange by flow (FR-15) moves the frames through the host's frame moves; it is one undo step (⌘Z or the toast).
  const { arrange, rearrange } = useArrange(docApi, frameCommands, root);
  useEffect(
    () =>
      registerMenu(
        "canvas",
        emptyCanvasItems({
          addNote: placeNote,
          arrange,
          rearrange,
          critDeck: () => view.getState().openTool({ kind: "crit", ids: targetsNow(view, docApi) }),
          showConnectors: () => view.getState().toggleConnectors(),
          showHidden: () => view.getState().showHiddenConnectors(),
          fitAll: personFit,
        }),
      ),
    [arrange, rearrange, personFit, placeNote, view, docApi],
  );
  // /arrange in the composer (FR-15) does what the canvas menu's Arrange by flow does.
  useEffect(() => (arrange ? registerCommand({ name: "arrange", description: "the screens by flow, left to right", run: arrange }) : undefined), [arrange]);
  useCheckInChromeCommand();
  useCanvasInput({ view, root, marquee, frames: framesRef, fit, motion, touched, openMenu: openCanvasMenu, pointer, placeNote, docApi });
  useCanvasArrival(root);

  const focusedAny = useView((s) => s.focusedFrame !== null);
  return (
    <div ref={root} className="ed-canvas" role="region" aria-label="Canvas" data-testid="editor-canvas" data-focused-any={focusedAny ? "" : undefined}>
      <div ref={marquee} className="ed-marquee" aria-hidden="true" data-testid="editor-marquee" hidden />
      <div ref={world} className="ed-world" data-testid="editor-world">
        <LodProvider value={lod}>
          {frames.map((f) => (
            <FrameView key={f.id} frame={f} step={nums.get(f.id)} dim={nums.size > 0 && !nums.has(f.id)} />
          ))}
        </LodProvider>
        {/* Above the frames, so the source dot sits on the edge; routes stay 16 px clear of every frame. */}
        <ConnectorLayer frames={frames} arrows={arrows} zoom={connectorZoom} />
        <NotesLayer frames={frames} />
        {/* SY-8: the Cloud bundle's canvas layer, over the frames and under the selection and overlay (#953). */}
        <CanvasLayerSlot />
        <Guides />
        <SpreadBracket />
        <PeerCursors />
      </div>
      <CanvasDraw root={root} world={world} />
      <OverlayLayer />
      <FlowRecorder />
      <BuildBanner />
      <EmptyCanvas />
      <PagesBar />
      <PinDialog />
      <ChromeNotice />
      <Navigator onFit={personFit} onInput={personInput} onSettle={settle} canvas={root} />
    </div>
  );
}

/** One screen: its header above it, and under it the frame at its level of detail. Renders only when it or its selection changes. */
const FrameView = memo(function FrameView({ frame: f, step, dim }: { frame: Frame; step?: number; dim?: boolean }) {
  const selected = useView((s) => s.selected === f.id || s.selection.includes(f.id));
  const focused = useView((s) => s.focusedFrame === f.id);
  const histHover = useView((s) => s.historyHover.includes(f.id));
  const view = useViewApi();
  return (
    <div
      className="ed-fr"
      role="group"
      aria-label={f.draft ? `${f.name}, draft` : `${f.name}, ${f.route}`}
      data-frame={f.id}
      data-frame-name={f.name}
      data-selected={selected ? "" : undefined}
      data-focused={focused ? "" : undefined}
      data-hist-hover={histHover ? "" : undefined}
      data-dim={dim ? "" : undefined}
      data-step={step}
      data-testid="editor-frame"
      style={{ left: f.x, top: f.y, width: f.w, height: f.h, ["--ed-w" as string]: f.w }}
      // The hovered frame's connectors are at full strength (E05 FR-12).
      onPointerEnter={() => view.getState().setHoveredFrame(f.id)}
      onPointerLeave={() => {
        if (view.getState().hoveredFrame === f.id) view.getState().setHoveredFrame(null);
      }}
    >
      <FrameHeader frame={f} />
      <FrameBody frame={f} />
      <CompareSlider frameId={f.id} />
      <ViewingCover frame={f} />
      <FrameEdges frame={f} />
      {step !== undefined && <StepBadge frame={f} step={step} />}
    </div>
  );
});

/** A picked flow's step number on its frame; on hover or focus its × takes the screen out of the flow (the screen stays). */
function StepBadge({ frame, step }: { frame: Frame; step: number }) {
  const cmds = useCommands();
  const view = useViewApi();
  const picked = useView((s) => s.flow);
  const flow = useDoc((s) => s.flows.find((x) => x.id === picked) ?? null);
  const drop = () => {
    if (!flow) return;
    if (removeStep(cmds, flow, frame) !== "last") return;
    // The last step: an empty flow is a Delete flow, so ask in a toast (the Flows panel may be closed).
    const { removeFlow, newFlow } = cmds;
    toast(`Delete ${flow.name}? It has no other screens`, {
      action: {
        label: "Delete flow",
        run: () => {
          removeFlow?.(flow.id);
          view.getState().pickFlow(flow.id);
          toast("Flow deleted", newFlow ? { undo: () => newFlow(flow) } : {});
        },
      },
    });
  };
  return (
    <span className="ed-stepn">
      <span className="ed-stepn-n" aria-label={`Step ${step}`} data-testid="editor-step">
        {step}
      </span>
      {cmds.removeFlowStep && flow && (
        <button
          type="button"
          className="ed-stepn-x"
          data-testid="editor-step-remove"
          aria-label={`Remove ${frame.name} from ${flow.name}`}
          title="Remove from flow"
          onClick={drop}
        >
          ×
        </button>
      )}
    </span>
  );
}

/**
 * Writes the camera to the world layer and the canvas grid, outside React, once per animation frame at most.
 *
 * The connectors (flow/ConnectorLayer.tsx) are drawn for the settled zoom (`connectors`, flow/connectorZoom.ts)
 * and read their own copy of the zoom variables (`--ed-conn-*`, editor.css), both written once the wheel or pinch has
 * been still for WHEEL_IDLE_MS, not on every frame of a zoom: a zoom variable changing on the canvas restyles
 * everything under it, and a canvas of 40 screens has 1560 connectors found in code, each a group, line, dot, hit
 * stroke and arrowhead (about 80 ms a frame, SY-6), routed again for each step of the headers' size. Mid-zoom they
 * scale with the world; when the zoom settles they re-route and are back to their size on screen. The wait restarts
 * on input, not on a written frame, so a slow frame never ends a zoom early.
 */
function useCameraWriter(
  view: ViewStore,
  root: React.RefObject<HTMLDivElement | null>,
  world: React.RefObject<HTMLDivElement | null>,
  connectors: ConnectorZoom,
) {
  useEffect(() => {
    let raf = 0;
    let connectorZoom = Number.NaN;
    let connectorTimer: ReturnType<typeof setTimeout> | null = null;
    const writeConnectors = () => {
      connectorTimer = null;
      const r = root.current;
      const { zoom } = view.getState().camera;
      // Back where it was to a part in a thousand (a zoom out and in again): nothing on screen would change.
      if (!r || Math.abs(zoom / connectorZoom - 1) < SAME_ZOOM) return;
      connectorZoom = zoom;
      r.style.setProperty("--ed-conn-zoom", String(zoom));
      r.style.setProperty("--ed-conn-px", `${1 / zoom}px`);
      r.style.setProperty("--ed-conn-chrome", String(chromeScale(zoom)));
      connectors.set(zoom);
    };
    const waitForStill = () => {
      if (connectorTimer) clearTimeout(connectorTimer);
      connectorTimer = setTimeout(writeConnectors, WHEEL_IDLE_MS);
    };
    // A wheel or a pinch still going: the settled zoom waits on (only while one is pending).
    const onInput = () => {
      if (connectorTimer) waitForStill();
    };
    const el = root.current;
    el?.addEventListener("wheel", onInput, { passive: true });
    el?.addEventListener("gesturechange", onInput);
    const write = () => {
      raf = 0;
      const r = root.current;
      const w = world.current;
      if (!r || !w) return;
      const { x, y, zoom } = view.getState().camera;
      w.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
      r.style.setProperty("--k-zoom", String(zoom));
      r.style.setProperty("--ed-px", `${1 / zoom}px`);
      r.style.setProperty("--ed-chrome", String(chromeScale(zoom)));
      if (Number.isNaN(connectorZoom)) writeConnectors();
      else if (Math.abs(zoom / connectorZoom - 1) >= SAME_ZOOM) waitForStill();
      // The grid (SH-1): every 20 canvas px from 50%, every 40 from 25% to 50%, none below 25%.
      const g = gridSpacing(zoom);
      r.dataset.grid = g ? String(g) : "none";
      if (g) {
        r.style.backgroundSize = `${g * zoom}px ${g * zoom}px`;
        r.style.backgroundPosition = `${x}px ${y}px`;
      }
    };
    write();
    let last = view.getState().camera;
    const off = view.subscribe((s) => {
      if (s.camera === last) return;
      last = s.camera;
      if (!raf) raf = requestAnimationFrame(write);
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
      if (connectorTimer) clearTimeout(connectorTimer);
      el?.removeEventListener("wheel", onInput);
      el?.removeEventListener("gesturechange", onInput);
    };
  }, [view, root, world, connectors]);
}

/**
 * The controls Space presses (a button, a menu item, a checkbox...): the canvas never takes that press from them. A
 * text field never gets this far: it owns the keyboard (keys.ts `isTextField`, SY-1).
 */
const CONTROL =
  "button, a[href], summary, input, select, [role=button], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=tab], [role=switch], [role=checkbox], [role=radio]";

function isControl(t: EventTarget | null): boolean {
  return typeof Element !== "undefined" && t instanceof Element && !!t.closest(CONTROL);
}

/** The keys that are only ever held with another one: pressing one alone is not input that stops a flight. */
const MODIFIER_KEYS = new Set(["Shift", "Meta", "Control", "Alt", "CapsLock", "Fn", "OS"]);

interface CanvasInput {
  docApi: ReturnType<typeof useDocApi>;
  view: ViewStore;
  root: React.RefObject<HTMLDivElement | null>;
  marquee: React.RefObject<HTMLDivElement | null>;
  frames: React.RefObject<readonly Frame[]>;
  fit: () => void;
  motion: CameraMotion;
  /** Set once the person moves the camera (a saved camera is restored only before that). */
  touched: React.RefObject<boolean>;
  /** Opens the canvas menu at the pointer, in window px; false when it has nothing to show. */
  openMenu: (at: { x: number; y: number }) => boolean;
  /** Set to the pointer's last place over the canvas, in canvas px (where N puts a note). */
  pointer: React.RefObject<{ x: number; y: number } | null>;
  /** N: a note at the pointer (FR-16); missing when the host saves no notes. */
  placeNote: (() => void) | undefined;
}

/** Wheel, pinch, drag, the marquee, the canvas menu and the camera keys on the canvas. */
function useCanvasInput({ view, root, marquee, frames, fit, motion, touched, openMenu, pointer, placeNote, docApi }: CanvasInput) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const cam = () => view.getState().camera;
    const set = (c: Camera) => {
      touched.current = true;
      view.getState().setCamera(c);
    };
    const local = (e: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    let space = false;
    // Space went down on a focused control (it stays the control's: the browser presses it on keyup), and whether a
    // Space-drag has panned since, in which case the keyup is the canvas's and the control must not fire.
    let spaceOnControl = false;
    let spacePanned = false;

    // WebKit's pinch (Safari, and Tauri on macOS) comes as gesture events, not as a ⌘-wheel.
    const pinch = listenPinch(el, {
      zoomBy: (factor, clientX, clientY) => {
        const p = local({ clientX, clientY });
        set(zoomAt(cam(), factor, p.x, p.y));
      },
      stop: () => motion.stop(),
      settleSoon: () => motion.settleSoon(),
    });

    // Not passive: ⌘/Ctrl + wheel (and a pinch, which Chromium and Firefox send as one) must not zoom the page.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      motion.stop();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      const c = cam();
      if (e.ctrlKey || e.metaKey) {
        // A WebKit pinch is zoomed by its gesture events; a ⌘-wheel during one would zoom it twice.
        if (pinch.active()) return;
        const p = local(e);
        set(zoomAt(c, Math.exp(-Math.max(-50, Math.min(50, dy)) * 0.01), p.x, p.y));
      } else {
        set({ ...c, x: c.x - dx, y: c.y - dy });
      }
      // Once the wheel (and a trackpad's momentum) is still, back inside the soft bounds.
      motion.settleSoon();
    };

    // A pan or a marquee in progress: where it started, and whether it has moved past a click yet.
    let baseLayers: readonly DrawnRef[] = [];
    let drag: { id: number; sx: number; sy: number; cam: Camera; moved: boolean; mode: "pan" | "marquee" } | null = null;
    const hideMarquee = () => {
      const m = marquee.current;
      if (m) m.hidden = true;
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || t.closest(".ed-isl, .ed-pop, .ed-conn-pop, .ed-note, button, a, input, textarea")) return;
      // Any input stops a flight where it is.
      motion.stop();
      // A press the overlay took for itself (a spacing or resize handle, #561) is neither a marquee nor a frame press.
      if (overlayHandled(e) && !t.closest("[data-frame]")) return;
      // A press on a connector selects it (E05 › Select); Space and the middle button still pan over it.
      const connector = t.closest<SVGElement>("[data-connector]")?.dataset.connector;
      if (connector && (e.button ?? 0) === 0 && !space) {
        e.preventDefault();
        view.getState().selectConnector(connector);
        return;
      }
      const frame = t.closest<HTMLElement>("[data-frame]")?.dataset.frame ?? null;
      // jsdom sends pointer events without a button; a browser always says which.
      const button = e.button ?? 0;
      if (button === 0 && frame && !space) {
        // The overlay selected an element in the frame (and the frame with it).
        // ⇧-click adds the frame to the selection (or takes it out), in the order clicked: New flow walks it so (FR-14).
        if (!overlayHandled(e)) {
          const sel = view.getState().selection;
          if (e.shiftKey) view.getState().selectMany(sel.includes(frame) ? sel.filter((id) => id !== frame) : [...sel, frame]);
          else view.getState().select(frame);
        }
        return;
      }
      if (button !== 0 && button !== 1) return;
      e.preventDefault();
      if (space) spacePanned = true;
      // Space and the middle button pan; a plain press on the empty canvas is a marquee (the Select tool), which
      // clears the selection when it does not move.
      const mode = button === 0 && !space ? "marquee" : "pan";
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, cam: cam(), moved: false, mode };
      // ⇧ adds to the drawn layers already picked.
      baseLayers = e.shiftKey ? view.getState().drawSelection : [];
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // No such pointer (a synthetic event): the drag still follows moves over the canvas.
      }
      if (mode === "pan") el.dataset.panning = "";
    };
    const onMove = (e: PointerEvent) => {
      const here = local(e);
      pointer.current = toCanvas(cam(), here.x, here.y);
      if (!drag || drag.id !== e.pointerId) return;
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) < CLICK_SLOP) return;
      drag.moved = true;
      if (drag.mode === "pan") {
        set({ ...drag.cam, x: drag.cam.x + dx, y: drag.cam.y + dy });
        return;
      }
      // The marquee, in canvas-element px, drawn outside React; the frames it touches are selected as it goes.
      const a = local({ clientX: drag.sx, clientY: drag.sy });
      const b = local(e);
      const m = marquee.current;
      if (m) {
        m.hidden = false;
        m.style.transform = `translate(${Math.min(a.x, b.x)}px, ${Math.min(a.y, b.y)}px)`;
        m.style.width = `${Math.abs(b.x - a.x)}px`;
        m.style.height = `${Math.abs(b.y - a.y)}px`;
      }
      const c = cam();
      const p = toCanvas(c, a.x, a.y);
      const q = toCanvas(c, b.x, b.y);
      // The frames and the drawn layers it touches are picked together, through one setter.
      const scene = readScene(canvasScene().doc);
      const hit = layersIn(scene, p.x, p.y, q.x, q.y).map((id) => refOf(scene.layers[id]!));
      view
        .getState()
        .pickMany(boxesInMarquee(frames.current, p.x, p.y, q.x, q.y), [...baseLayers, ...hit.filter((h) => !baseLayers.some((b) => b.id === h.id))]);
      // The images the marquee touches are picked with the frames.
      const [x0, x1, y0, y1] = [Math.min(p.x, q.x), Math.max(p.x, q.x), Math.min(p.y, q.y), Math.max(p.y, q.y)];
      const imgs = docApi
        .getState()
        .notes.filter((n) => n.image && n.x < x1 && n.x + n.w > x0 && n.y < y1 && n.y + n.image.h > y0)
        .map((n) => n.id);
      view.getState().setSelectedNotes(imgs, true);
    };
    const onUp = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      const { moved, mode } = drag;
      if (!moved && mode === "marquee") view.getState().select(null);
      drag = null;
      hideMarquee();
      delete el.dataset.panning;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // Not captured.
      }
      // A pan past the soft bounds eases back once it is let go.
      if (moved && mode === "pan") motion.settle();
    };

    // Double-click on empty canvas: nothing (SH-1, "No accidental frames or notes"). On a frame (not its header, which
    // renames, and not what the overlay took: text, a component) it focuses the frame (E04 FR-1) and flies to it.
    const onDblClick = (e: MouseEvent) => {
      e.preventDefault();
      const t = e.target as Element | null;
      const id = t?.closest(".v-fh, .ed-isl, .ed-pop, button, input, textarea") ? undefined : t?.closest<HTMLElement>("[data-frame]")?.dataset.frame;
      const frame = id ? frames.current.find((f) => f.id === id) : undefined;
      if (!frame || overlayHandled(e)) return;
      view.getState().focusFrame(frame.id);
      touched.current = true;
      motion.fly(fitCamera([frame], el.clientWidth, el.clientHeight));
    };

    // Right-click on the empty canvas: the canvas menu at the pointer. A frame's own menu comes with its slice.
    const onContextMenu = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (!t || t.closest(".ed-isl, .ed-pop, .ed-note, [data-frame]")) return;
      const here = local(e);
      pointer.current = toCanvas(cam(), here.x, here.y);
      if (!openMenu({ x: e.clientX, y: e.clientY })) return;
      e.preventDefault();
      motion.stop();
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTextField(e.target)) return;
      // Any input stops a flight where it is (a modifier alone is not input yet).
      if (!MODIFIER_KEYS.has(e.key)) motion.stop();
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === " " && !mod) {
        if (!space) {
          space = true;
          spaceOnControl = isControl(e.target);
          spacePanned = false;
          el.dataset.space = "";
        }
        // On a focused button or menu item Space still presses it (the browser does that on keyup); only a Space-drag
        // over the canvas takes the press away (onKeyUp). Anywhere else Space is the canvas's: no page scroll.
        if (!spaceOnControl) e.preventDefault();
        return;
      }
      const w = el.clientWidth;
      const h = el.clientHeight;
      const selectedFrames = () => {
        const ids = new Set(view.getState().selection);
        const one = view.getState().selected;
        if (one) ids.add(one);
        return frames.current.filter((f) => ids.has(f.id));
      };
      if (e.shiftKey && !mod && !e.altKey && (e.code === "Digit1" || e.key === "!")) {
        e.preventDefault();
        touched.current = true;
        fit();
      } else if (e.shiftKey && !mod && !e.altKey && (e.code === "Digit2" || e.key === "@")) {
        // ⇧2: zoom to the selection; nothing selected, nothing to do.
        e.preventDefault();
        const sel = selectedFrames();
        if (sel.length) set(fitCamera(sel, w, h));
      } else if (mod && !e.altKey && (e.key === "=" || e.key === "+" || e.code === "Equal" || e.code === "NumpadAdd")) {
        e.preventDefault();
        set(stepCamera(cam(), 1, w / 2, h / 2));
        motion.settle();
      } else if (mod && !e.altKey && (e.key === "-" || e.key === "_" || e.code === "Minus" || e.code === "NumpadSubtract")) {
        e.preventDefault();
        set(stepCamera(cam(), -1, w / 2, h / 2));
        motion.settle();
      } else if (mod && !e.altKey && !e.shiftKey && (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0")) {
        e.preventDefault();
        set(zoomCameraTo(cam(), 1, w / 2, h / 2));
        motion.settle();
      } else if (!mod && !e.altKey && !e.shiftKey && !e.repeat && (e.code === "KeyF" || e.key === "f" || e.key === "F")) {
        // F: fly to the selected frame (SH-2); with nothing selected, nothing happens.
        const id = view.getState().selected;
        const frame = id ? frames.current.find((f) => f.id === id) : undefined;
        if (!frame) return;
        e.preventDefault();
        touched.current = true;
        view.getState().focusFrame(frame.id);
        motion.fly(fitCamera([frame], w, h));
      } else if (placeNote && !mod && !e.altKey && !e.shiftKey && !e.repeat && e.code === "KeyN") {
        // N: a note where the pointer is (FR-16).
        e.preventDefault();
        placeNote();
      } else if (e.key === "Escape" && !view.getState().popover && view.getState().selectedConnector) {
        view.getState().selectConnector(null);
      } else if (e.key === "Escape" && !view.getState().popover && view.getState().focusedFrame) {
        // The first Esc leaves focus (the frame stays selected); the next clears the selection.
        view.getState().focusFrame(null);
      } else if (e.key === "Escape" && !view.getState().popover && view.getState().selected) {
        view.getState().select(null);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== " ") return;
      // A Space-drag panned while a control had focus (say Fit, just clicked): that Space was a pan, not a press.
      if (spaceOnControl && spacePanned) e.preventDefault();
      space = spaceOnControl = spacePanned = false;
      delete el.dataset.space;
    };
    const onBlur = () => {
      space = spaceOnControl = spacePanned = false;
      delete el.dataset.space;
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    el.addEventListener("dblclick", onDblClick);
    el.addEventListener("contextmenu", onContextMenu);
    document.addEventListener("keydown", onKey);
    document.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      pinch.detach();
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      el.removeEventListener("dblclick", onDblClick);
      el.removeEventListener("contextmenu", onContextMenu);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [view, root, marquee, frames, fit, motion, touched, openMenu, pointer, placeNote]);
}
