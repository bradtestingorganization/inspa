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
import { ORIGINAL_APP } from "@inspa/protocol";
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { liquid } from "@inspa/kit/motion";
import { chromeScale, frameBounds, zoomAt, type Camera, type Frame } from "./doc.js";
import { PinDialog, usePinKey } from "./frames/PinDialog.js";
import { PagesBar } from "./flow/PagesBar.js";
import { EmptyCanvas, useCanvasArrival } from "./EmptyCanvas.js";
import { CompareSlider } from "./surfaces/compare.js";
import { FrameBody, LodProvider, useLevelOfDetail } from "./FrameBody.js";
import { BuildBanner } from "./frames/BuildBanner.js";
import { Navigator } from "./Navigator.js";
import { overlayLink } from "./layers/overlayLink.js";
import { OverlayLayer } from "./overlay/OverlayLayer.js";
import { overlayHandled, OverlayContext, type OverlayStore } from "./overlay/selection.js";
import type { SnapshotSource } from "./snapshots.js";
import { useShowArrivals } from "./drafts/lookAt.js";
import { useCommands, useDoc, useDocApi, useSession, useView, useViewApi } from "./stores.js";
import { announce } from "./regions.js";
import { emptyCanvasItems, registerMenu } from "./surfaces/menu.js";
import { openMenu as openSurfaceMenu } from "./surfaces/Surfaces.js";
import { cameraNudge, frameBox, RAIL_BOTTOM, RAIL_TOP } from "./panels/geometry.js";
import { BOTTOM as SHEET_BOTTOM, TOP as SHEET_TOP } from "./inspector/glide.js";
import type { ViewStore } from "./view.js";
import {
  boundCamera,
  boxesInMarquee,
  clearOfChrome,
  fitFrames,
  gridSpacing,
  hasSavedCamera,
  keepInSafe,
  NO_INSETS,
  stepCamera,
  toCanvas,
  zoomCameraTo,
  type Camera as CamState,
  type ChromeRows,
  type Insets,
} from "./camera.js";
import { canvasSafeArea, createCameraMotion, listenPinch, openPageCamera, useCameraMemory, WHEEL_IDLE_MS, type CameraMotion } from "./canvasCamera.js";
import { isTextField } from "./keys.js";
import { CanvasDraw, refOf } from "./scene/CanvasDraw.js";
import { addDraftAt, draftBeside, draftSize, pasteTextAt, registerDraftAdder, topLevelBoxes, withDrawings } from "./scene/canvasMenu.js";
import { can } from "./people/roles.js";
import { useRole } from "./people/useRole.js";
import { drawnScreens, useDrawnScreens } from "./scene/alone.js";
import { canvasBox } from "./scene/arrange.js";
import { layersIn } from "./scene/draw.js";
import { canvasScene } from "./scene/canvasScene.js";
import { readScene } from "./scene/yscene.js";
import type { DrawnRef } from "./view.js";
import { FrameEdges } from "./frames/FrameEdges.js";
import type { RunsStore } from "./runs/store.js";
import { FrameHeader } from "./frames/FrameHeader.js";
import { AURA_WORK_MS } from "./runs/editing.js";
import { type FrameAuraState, openFrameRun, useFrameAura } from "./runs/editingFrames.js";
import { useSampleWriter } from "./frames/SampleChip.js";
import { canMutateWhileViewing } from "./history/readOnly.js";
import { toast } from "./surfaces/toasts.js";
import { ViewingCover } from "./history/ViewingCover.js";
import { Guides } from "./frames/Guides.js";
import { SpreadBracket } from "./frames/SpreadBracket.js";
import { PrototypeLinks } from "./flow/PrototypeLinks.js";
import { ConnectorLayer } from "./flow/ConnectorLayer.js";
import { createConnectorZoom, type ConnectorZoom } from "./flow/connectorZoom.js";
import { addNote, stepNumbers } from "./flow/flows.js";
import { removeStep } from "./flow/removeStep.js";
import { focusNoteWhenDrawn, NotesLayer } from "./flow/NotesLayer.js";

/** A press that moves less than this is a click (select), not a pan or a marquee. */
const CLICK_SLOP = 4;
/** Zooms this close (relative) draw the connectors the same: a settled zoom that moved less is not written again. */
const SAME_ZOOM = 1e-3;
/** CS-1: how long the first fit waits for the project's name and which design is open before it fits all the same. */
const FIRST_FIT_WAIT_MS = 600;
/**
 * The same wait when a camera is saved here: on a busy computer the names can take over a second, and a fit before them
 * loses the person's place. With none saved a long wait would only move the pages under a person who has begun.
 */
const RESTORE_WAIT_MS = 3000;

export function Canvas({ snapshots, runs }: { snapshots?: SnapshotSource; runs?: RunsStore }) {
  useShowArrivals();
  const view = useViewApi();
  const docApi = useDocApi();
  const frames = useDoc((s) => s.frames);
  const arrows = useDoc((s) => s.arrows);
  const loaded = useDoc((s) => s.loaded);
  // The picked flow (E05 FR-14): the other frames dim to 30% and its steps get ink numbers.
  const flows = useDoc((s) => s.flows);
  const pickedId = useView((s) => s.flow);
  const nums = useMemo(() => stepNumbers(flows.find((f) => f.id === pickedId) ?? null), [flows, pickedId]);
  // Each design keeps its own camera, so its key waits for which one is open.
  const commands = useCommands();
  const place = useSession((s) => {
    const open = s.designs?.open ?? ORIGINAL_APP;
    return commands.designs && !s.designs ? null : s.project && open !== ORIGINAL_APP ? `${s.project}/${open}` : s.project;
  });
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
  useCameraMemory(view, place, wasTouched);
  const motion = useMemo(
    () =>
      createCameraMotion(
        view,
        () => ({ w: root.current?.clientWidth ?? 0, h: root.current?.clientHeight ?? 0 }),
        () => frameBounds(withDrawings(framesRef.current)),
        (flying) => {
          const el = root.current;
          // The world layer says it moves while the camera spring or a flight runs (V3-02 › DOM contract).
          const w = world.current;
          if (!el) return;
          if (flying) {
            el.dataset.flying = "";
            if (w) w.dataset.state = "moving";
          } else {
            delete el.dataset.flying;
            if (w) w.dataset.state = "still";
          }
        },
      ),
    [view],
  );
  useEffect(() => () => motion.stop(), [motion]);
  // Level of detail (SH-3, lod.ts): which frames are blocks, snapshots or live, from the camera subscription.
  const lod = useLevelOfDetail(root, snapshots);
  // The safe area (V3-02): the canvas between the open islands, plus 24 px. Fit, focus and first open aim at it.
  const safe = useCallback((): Insets => (root.current ? canvasSafeArea(root.current) : NO_INSETS), []);
  // First open: the camera starts at the fit, no motion (MO-CV-5).
  const fit = useCallback(() => {
    const el = root.current;
    if (el) view.getState().setCamera(fitFrames(frames, el.clientWidth, el.clientHeight, safe()), "open");
  }, [frames, view, safe]);
  useSafeAreaCamera(root, view, framesRef, motion, safe, useContext(OverlayContext));
  // The person's fit (⇧1, the navigator, the canvas menu): the camera spring (V3-02 MO-CV-1).
  const glideFit = useCallback(() => {
    const el = root.current;
    if (!el) return;
    motion.glideTo(fitFrames(withDrawings(framesRef.current), el.clientWidth, el.clientHeight, safe()));
  }, [motion, safe]);
  // The person moved the camera from an island (the navigator, its zoom menu, the minimap) or the canvas menu: that
  // is input, so it stops a flight or an ease where it is (SH-2), and a saved camera is no longer restored over it.
  const personInput = useCallback(() => {
    motion.stop();
    touched.current = true;
  }, [motion]);
  /** A navigator zoom landed: ease back inside the soft bounds, as after a key zoom (SH-2). */
  const settle = useCallback(() => motion.settle(), [motion]);
  const personFit = useCallback(() => {
    touched.current = true;
    glideFit();
  }, [glideFit]);
  const openCanvasMenu = useCallback((at: { x: number; y: number }) => openSurfaceMenu("canvas", at.x, at.y), []);
  // Where the pointer last was over the canvas, in canvas px: N and the menu's Add a note put a note there (FR-16).
  const pointer = useRef<{ x: number; y: number } | null>(null);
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

  // The frames' first arrival fits them in the window, once: after that the camera is the person's. CS-1: reload never
  // moves the camera, so the fit waits for the project's name (its saved camera, put back by useCameraMemory above,
  // places the camera first and the fit never runs), or for as long as the wait below, for a host that never names one.
  const [waited, setWaited] = useState(false);
  const hasFrames = frames.length > 0;
  const project = useSession((s) => s.project);
  // One wait from the frames' first arrival (not restarted by each later batch of frames).
  useEffect(() => {
    if (!loaded || !hasFrames || place || waited) return;
    const t = setTimeout(() => setWaited(true), hasSavedCamera(project ?? null) ? RESTORE_WAIT_MS : FIRST_FIT_WAIT_MS);
    return () => clearTimeout(t);
  }, [loaded, hasFrames, place, waited, project]);
  useEffect(() => {
    if (!loaded || !frames.length || view.getState().placed) return;
    if (place || waited) fit();
  }, [loaded, frames, fit, view, place, waited]);

  usePinKey();
  // The empty canvas's menu (E12 SF-3): only what the canvas can do so far; the rest arrives with its slice. Fit all
  // from the menu is the person's input, like the navigator's (SH-2).
  // Show connectors is ⇧C; Show hidden connectors brings back the ones hidden from a connector's popover (E05).
  // Paste and Add a draft (SH-1) draw into the canvas scene where the menu opened, one undo step each, like F and T;
  // the new layer is picked, so Delete or the inspector acts on it next. A viewer's menu has neither.
  const editable = can(useRole(), "edit");
  const drawVerbs = useMemo(() => {
    if (!editable) return {};
    const where = () => {
      const el = root.current;
      return pointer.current ?? (el ? toCanvas(view.getState().camera, el.clientWidth / 2, el.clientHeight / 2) : { x: 0, y: 0 });
    };
    const pick = (l: ReturnType<typeof addDraftAt>) => {
      if (l) view.getState().setDrawSelection([refOf(l)]);
    };
    // A draft takes the focused screen's size chip, else the selected screen's (#1932).
    const size = () => draftSize(docApi.getState().frames, [view.getState().focusedFrame, view.getState().selected]);
    return {
      addDraft: () => pick(addDraftAt(where(), size())),
      paste: () => {
        const at = where();
        navigator.clipboard?.readText?.().then(
          (text) => pick(pasteTextAt(text, at)),
          () => undefined,
        );
      },
    };
  }, [editable, view, docApi]);
  // Home › Blank draft in an open project (#1932, PF-Explore › P0-7): a draft frame on this canvas, beside every frame and
  // drawing, the focused screen's size, picked and flown to. One undo step, like Add a draft.
  useEffect(() => {
    if (!editable) return;
    return registerDraftAdder(() => {
      const frames = docApi.getState().frames;
      const size = draftSize(frames, [view.getState().focusedFrame, view.getState().selected]);
      const at = draftBeside(frames, topLevelBoxes(readScene(canvasScene().doc)));
      const layer = addDraftAt(at, size);
      if (!layer) return null;
      view.getState().pickMany([], [refOf(layer)]);
      const el = root.current;
      if (el) {
        touched.current = true;
        motion.fly(fitFrames([{ ...at, ...size }], el.clientWidth, el.clientHeight, safe()));
      }
      return layer;
    });
  }, [editable, view, docApi, motion, safe]);
  useEffect(
    () =>
      registerMenu(
        "canvas",
        emptyCanvasItems({
          ...drawVerbs,
          addNote: placeNote,
          showConnectors: () => view.getState().toggleConnectors(),
          showHidden: () => view.getState().showHiddenConnectors(),
          fitAll: personFit,
        }),
      ),
    [personFit, placeNote, view, docApi, drawVerbs],
  );
  useCanvasInput({ view, root, marquee, frames: framesRef, fit: glideFit, motion, touched, openMenu: openCanvasMenu, pointer, placeNote, docApi, safe });
  useCanvasArrival(root);
  useOpenPage(view, framesRef, root, motion, touched);

  // A picked page that left the canvas (a version, once one is kept) is no longer picked.
  const were = useRef(frames);
  useEffect(() => {
    const gone = were.current.filter((f) => !frames.some((x) => x.id === f.id)).map((f) => f.id);
    were.current = frames;
    const { selection, selectMany } = view.getState();
    if (frames.length && selection.some((id) => gone.includes(id))) selectMany(selection.filter((id) => !gone.includes(id)));
    // Undoing a new page takes it away from under the camera: go to the pages that are left, not to an empty canvas.
    const el = root.current;
    const { placed, focusedFrame, camera: c } = view.getState();
    if (!gone.length || !frames.length || !el || !placed || focusedFrame) return;
    const s = safe();
    const inSight = frames.some((f) => {
      const x = f.x * c.zoom + c.x;
      const y = f.y * c.zoom + c.y;
      return x + f.w * c.zoom > s.left && x < el.clientWidth - s.right && y + f.h * c.zoom > s.top && y < el.clientHeight - s.bottom;
    });
    if (!inSight) glideFit();
  }, [frames, view, safe, glideFit]);

  const focusedAny = useView((s) => s.focusedFrame !== null);
  const placed = useView((s) => s.placed);
  const debugSafe = useMemo(() => typeof location !== "undefined" && new URLSearchParams(location.search).get("debug") === "safe", []);
  return (
    <div
      ref={root}
      className="ed-canvas"
      role="region"
      aria-label={`Canvas, ${frames.length} ${frames.length === 1 ? "screen" : "screens"}`}
      // V3-04: the canvas region takes focus itself (F6, Esc out of the composer: regions.tsx focusCanvas, which makes
      // it focusable then); its focus is the selection ring.
      data-region="canvas"
      data-testid="editor-canvas"
      data-focused-any={focusedAny ? "" : undefined}
      data-placed={placed ? "" : undefined}
    >
      <div ref={marquee} className="ed-marquee" aria-hidden="true" data-testid="editor-marquee" hidden />
      <div ref={world} className="ed-world" data-testid="editor-world" data-world="" data-motion="camera" data-state="still">
        {/* The frames are a list for screen readers (V3-02 › Keys and accessibility); the world also holds connectors and notes. */}
        <div className="ed-frames" role="list" aria-label="Screens">
          <LodProvider value={lod}>
            {frames.map((f) => (
              <FrameView key={f.id} frame={f} step={nums.get(f.id)} dim={nums.size > 0 && !nums.has(f.id)} />
            ))}
          </LodProvider>
        </div>
        {/* Above the frames, so the source dot sits on the edge; routes stay 16 px clear of every frame. */}
        <ConnectorLayer frames={frames} arrows={arrows} zoom={connectorZoom} />
        <PrototypeLinks />
        <NotesLayer frames={frames} />
        <Guides />
        <SpreadBracket />
      </div>
      <CanvasDraw root={root} world={world} />
      <OverlayLayer />
      <BuildBanner />
      <EmptyCanvas {...(runs ? { runs } : {})} />
      <PagesBar />
      <PinDialog />
      <Navigator onFit={personFit} onInput={personInput} onSettle={settle} canvas={root} />
      <SafeAreaDebug root={root} safe={safe} debug={debugSafe} />
    </div>
  );
}

/** Where the page, or drawn screen, that is open alone stands on the canvas. */
const openBox = (id: string, frames: readonly Frame[]) => frames.find((f) => f.id === id) ?? drawnScreens().find((s) => s.id === id);

/**
 * One page open alone (`focusedFrame`): the camera fits it under its bar, again when another page opens in its place or
 * its size changes (useSafeAreaCamera does when a panel does), and goes back to where it was when all pages show again.
 */
function useOpenPage(
  view: ViewStore,
  frames: React.RefObject<readonly Frame[]>,
  root: React.RefObject<HTMLDivElement | null>,
  motion: CameraMotion,
  touched: React.RefObject<boolean>,
) {
  const id = useView((s) => s.focusedFrame);
  const pageSize = useDoc((s) => {
    const f = id ? s.frames.find((x) => x.id === id) : undefined;
    return f ? `${f.w}x${f.h}` : null;
  });
  const drawn = useDrawnScreens().find((s) => s.id === id);
  const size = pageSize ?? (drawn ? `${drawn.w}x${drawn.h}` : null);
  const back = useRef<{ camera: Camera; safe: Insets } | null>(null);
  useEffect(() => {
    if (!id) {
      const was = back.current;
      const el = root.current;
      back.current = null;
      if (!was || !el) return;
      // A panel that opened over the page is still there: the pages that were in sight stay clear of it.
      const now = canvasSafeArea(el);
      const less = now.left > was.safe.left + 0.5 || now.right > was.safe.right + 0.5;
      const to = less ? keepInSafe(was.camera, frames.current.map(frameBox), was.safe, now, el.clientWidth, el.clientHeight) : null;
      motion.fly(to ?? was.camera, "user");
      return;
    }
    // The page was taken off the canvas: all pages again.
    if (!size) return view.getState().focusFrame(null);
    const canvas = root.current;
    const page = openBox(id, frames.current);
    if (!canvas || !page) return;
    touched.current = true;
    back.current ??= { camera: view.getState().camera, safe: canvasSafeArea(canvas) };
    motion.fly(openPageCamera(canvas, page));
  }, [id, size, view, frames, root, motion, touched]);
}

/** V3-12 DOM contract: invisible `[data-testid=safe-area]` holding the current safe rect; `?debug=safe` outlines `[data-testid=editor-safe-area]`. */
function SafeAreaDebug({ root, safe, debug }: { root: React.RefObject<HTMLDivElement | null>; safe: () => Insets; debug: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const dbg = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      if (!root.current) return;
      const s = safe();
      const inset = `${s.top}px ${s.right}px ${s.bottom}px ${s.left}px`;
      if (ref.current) ref.current.style.inset = inset;
      if (dbg.current) dbg.current.style.inset = inset;
    };
    draw();
    return () => cancelAnimationFrame(raf);
  }, [root, safe]);
  return (
    <>
      <div ref={ref} className="ed-safe" aria-hidden="true" data-testid="safe-area" />
      {debug && <div ref={dbg} className="ed-safe-debug" aria-hidden="true" data-testid="editor-safe-area" />}
    </>
  );
}

/**
 * MO-CV-3 (the canvas's part): when the side panel or the right slot opens with nothing selected, the camera moves so
 * that no frame that was whole on screen ends under it (camera.ts keepInSafe: the smallest pan, or a fit in the new
 * safe area when the frames are wider than it), on the panel's own spring (glide), starting with the panel's morph
 * (the chrome's data-state); a close goes back to the camera the open left, if nobody moved it since. Watched from
 * the chrome's data-state and data-hidden, never from its boxes mid-morph; a window resize only moves the baseline.
 *
 * Making room for a selection is the chrome's own: the rail's MO-LS-4 (a panel opening over the selected frame) and
 * the inspector's MO-INS-1 (opening over the selection). With frames selected, the canvas moves only when the
 * selection is already clear of the new chrome itself (so the chrome doesn't move; in the safe area's 24 px band counts
 * as clear, #1157 part 3), keeping the other whole frames clear too
 * (the audit's /invoices selected, then the inspector opening over /settings); an element selected inside a frame
 * leaves the camera to the inspector. Such a move has no way back on close (MO-INS-2 keeps the camera).
 */
function useSafeAreaCamera(
  root: React.RefObject<HTMLDivElement | null>,
  view: ViewStore,
  framesRef: React.RefObject<readonly Frame[]>,
  motion: CameraMotion,
  safe: () => Insets,
  overlay: OverlayStore | null,
) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    let last: Insets | null = null;
    let size = { w: el.clientWidth, h: el.clientHeight };
    // The camera before and after an opening moved it (its close goes back, if nobody moved the camera since).
    let moved: { before: CamState; from: Insets; after: CamState } | null = null;
    // ⌘\ (V3-05 MO-ISL-2/3) is not a panel opening or closing (MO-CV-3): the islands leave and come back the way they
    // left, and the camera stays. While the default chrome is hidden the canvas keeps the safe area it had when it
    // left; showing it again compares with that, so the same chrome coming back moves nothing (#1226), and a panel
    // opened by the same key (a panel's digit, ⇧H) still makes its room.
    const chromeHidden = () => !!el.ownerDocument.querySelector('[data-testid="editor-chrome-default"]')?.hasAttribute("data-hidden");
    let hidden = chromeHidden();
    let shown: Insets | null = null;
    // Where the canvas's last glide over a selection is going (a covered selection's chrome shift stops only that one).
    let selGlide: CamState | null = null;
    // A press on the canvas is down (it may select a frame and become a drag), whether it has dragged, and the safe area
    // before an opening that came during it: the room for the selection waits for the release (a click), or never (a drag).
    let pressing = false;
    let dragged = false;
    let held: Insets | null = null;
    const near = (a: CamState, b: CamState) => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.zoom - b.zoom) < 1e-4;
    // Only a glide the canvas started over a selection: a panel's own MO-CV-3 glide (nothing selected) runs on.
    const stopSelGlide = () => {
      const t = motion.target();
      if (t && selGlide && near(t, selGlide)) motion.stop();
      selGlide = null;
    };
    // The safe area's margin band counts as clear of the chrome only at xl, where the chrome is drawn at its stores'
    // widths (camera.ts clearOfChrome); at lg and md (windowSize's data-size) the gate stays strict.
    const band = () => (el.closest<HTMLElement>('[data-testid="editor"]')?.dataset.size ?? "xl") === "xl";
    // The rows the side panel (MO-LS-4) and the inspector (MO-INS-1) cover: a selection above or below one is never
    // under it, so it is the canvas's to make room around, as the chrome won't move for it (#1157 part 4).
    const rows = (h: number): ChromeRows => ({
      left: { top: RAIL_TOP, bottom: h - RAIL_BOTTOM },
      right: { top: SHEET_TOP, bottom: h - SHEET_BOTTOM },
    });
    // A marquee in progress (useCanvasInput marks the root), or a frame dragged by its header.
    const gesture = () => el.dataset.marquee !== undefined || !!view.getState().dragging;
    // The opening's move, from the safe area `prev` to `s`: keep the whole frames clear of the new chrome (MO-CV-3).
    const makeRoom = (prev: Insets, s: Insets, w: number, h: number) => {
      const v = view.getState();
      const cam = motion.target() ?? v.camera;
      // An element inside a frame is the inspector's to make room for (MO-INS-1); the canvas leaves those alone.
      if ((overlay?.getState().selection.length ?? 0) > 0) return;
      // Drawn layers picked (DR-6, #1696): the inspector opens on them with its Draw section, and the canvas stays put, so a
      // marquee or a drag that picked them never slides away from the pointer.
      if (v.drawSelection.length > 0) return;
      const ids = new Set(v.selection);
      if (v.selected) ids.add(v.selected);
      // With their header lanes, as the chrome measures the selection (frameRect, frameBox).
      const keep = framesRef.current.filter((f) => ids.has(f.id)).map(frameBox);
      if (ids.size > 0 && keep.length === 0) return;
      // The selection is covered: the chrome shifts the camera for it (MO-LS-4, MO-INS-1), so the canvas's own glide,
      // if one still runs (the inspector's open a moment ago), stops where it is rather than race that shift. Nor does
      // the canvas move under a drag that made or carries the selection (a marquee, a frame dragged by its header): the
      // frames would slide away from the pointer mid-gesture.
      if (keep.length && (gesture() || pressing || !clearOfChrome(cam, keep, s, w, band(), rows(h)))) {
        if (gesture() && pressing) dragged = true;
        stopSelGlide();
        // A press that may still become a drag: decide on its release (a click makes the room then, a drag never).
        if (pressing && !gesture() && clearOfChrome(cam, keep, s, w, band(), rows(h))) held ??= prev;
        return;
      }
      // A panel that leaves frames wider than the new safe area fits them in it, zooming out (V3-02 MO-CV-3, #1157).
      // CS-1 States say a panel never zooms: the two disagree, so the shipped #1157 behaviour stays until product
      // settles it (#1526 comment).
      const to = keepInSafe(cam, framesRef.current, prev, s, w, h, keep, band(), rows(h));
      if (!to) return;
      // V3-07 MO-INS-2: deselecting (the inspector closing) keeps the camera, so a move made over a selection starts
      // no way back of its own; it only carries on one a panel's earlier open started (that panel's close still goes back).
      selGlide = keep.length ? to : null;
      if (keep.length) moved = moved ? { ...moved, after: to } : null;
      else moved = { before: moved?.before ?? cam, from: moved?.from ?? prev, after: to };
      // After the open's frame (#1447): that frame holds the panel's mount; the room's first move lands in the next.
      motion.glideTo(to, "glide", { afterFrame: true, ...(to.zoom === cam.zoom ? {} : { kind: "fit" as const }) });
    };
    const check = () => {
      const s = safe();
      let prev = last;
      last = s;
      const w = el.clientWidth;
      const h = el.clientHeight;
      const resized = w !== size.w || h !== size.h;
      size = { w, h };
      const nowHidden = chromeHidden();
      const hiding = nowHidden && !hidden;
      const showing = !nowHidden && hidden;
      hidden = nowHidden;
      if (hiding) shown = prev;
      if (showing) {
        prev = shown ?? prev;
        shown = null;
      }
      if (!prev || !view.getState().placed) return;
      const { focusedFrame } = view.getState();
      if (focusedFrame) {
        const page = openBox(focusedFrame, framesRef.current);
        if (page && !hidden && (resized || Math.abs(s.left - prev.left) > 0.5 || Math.abs(s.right - prev.right) > 0.5))
          motion.glideTo(openPageCamera(el, page), "glide", { kind: "focus" });
        return;
      }
      if (resized) {
        // V3-12 MO-TH-2/6: when a resize narrows or widens the safe area with a selected frame, keep it clear inside the safe area.
        const v = view.getState();
        const f = v.selected ? framesRef.current.find((fr) => fr.id === v.selected) : undefined;
        if (f) {
          const fl = f.x * v.camera.zoom + v.camera.x;
          const fr = (f.x + f.w) * v.camera.zoom + v.camera.x;
          const dx = cameraNudge({ left: fl, right: fr }, { left: s.left, right: w - s.right });
          if (Math.abs(dx) >= 1) motion.panBy(dx, 0, "camera", "chrome");
        }
        return;
      }
      // Hiding the chrome, or anything while it is hidden: the camera stays where it is.
      if (hidden) return;
      const dl = s.left - prev.left;
      const dr = s.right - prev.right;
      if (Math.abs(dl) < 0.5 && Math.abs(dr) < 0.5) return;
      const v = view.getState();
      // Where the camera is, or where the running spring is taking it (a panel opening mid-glide retargets).
      const cam = motion.target() ?? v.camera;
      if (dl < 0 || dr < 0) {
        // Closing: back to the camera the open left, once the safe area is back to where that open started and the
        // camera is still where the open put it. Something else closing (the inspector over a selection, which the
        // canvas never moved for) keeps the camera, and keeps the way back for the panel's own close.
        if (moved && !near(cam, moved.after)) moved = null;
        else if (moved && Math.abs(s.left - moved.from.left) < 0.5 && Math.abs(s.right - moved.from.right) < 0.5) {
          motion.glideTo(moved.before, "glide", { afterFrame: true, ...(moved.before.zoom === cam.zoom ? {} : { kind: "fit" as const }) });
          moved = null;
        }
        if (dl <= 0 && dr <= 0) return;
      }
      makeRoom(prev, s, w, h);
    };
    check();
    // Many attributes can change in one task: read the chrome once, at the end of it (still before the next frame).
    let queued = false;
    const soon = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        check();
      });
    };
    const mo = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === "childList") {
          soon();
          return;
        }
        if (
          r.target instanceof Element &&
          r.target.matches(
            '[data-testid="editor-side"], [data-testid="editor-panel"], [data-testid="editor-inspector"], .ed-isl, [data-testid="composer"], [data-testid="editor-pages-bar"], [data-testid="editor-rail"]',
          )
        ) {
          soon();
          return;
        }
      }
    });
    mo.observe(el.ownerDocument.body, { subtree: true, attributes: true, attributeFilter: ["data-state", "data-hidden"] });
    // The canvas's own chrome coming and going (the pages bar): its direct children only.
    mo.observe(el, { childList: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
    ro?.observe(el);
    // A press on a frame selects it (and opens the inspector) before it becomes a drag: once it does, the glide that
    // press started stops where it is, so the frame stays under the pointer.
    const offDrag = view.subscribe((st) => {
      if (!st.dragging) return;
      if (pressing) dragged = true;
      if (selGlide) stopSelGlide();
    });
    const onPress = (e: PointerEvent) => {
      if (e.button !== 0) return;
      pressing = true;
      dragged = false;
      held = null;
    };
    const onRelease = (e: PointerEvent) => {
      if (!pressing) return;
      pressing = false;
      const from = held;
      held = null;
      if (from && !dragged && e.type === "pointerup" && view.getState().placed) makeRoom(from, safe(), el.clientWidth, el.clientHeight);
    };
    el.addEventListener("pointerdown", onPress, true);
    window.addEventListener("pointerup", onRelease);
    window.addEventListener("pointercancel", onRelease);
    return () => {
      mo.disconnect();
      ro?.disconnect();
      offDrag();
      el.removeEventListener("pointerdown", onPress, true);
      window.removeEventListener("pointerup", onRelease);
      window.removeEventListener("pointercancel", onRelease);
    };
  }, [root, view, framesRef, motion, safe, overlay]);
}

/** One screen: its header above it, and under it the frame at its level of detail. Renders only when it or its selection changes. */
const FrameView = memo(function FrameView({ frame: f, step, dim }: { frame: Frame; step?: number; dim?: boolean }) {
  const selected = useView((s) => s.selected === f.id || s.selection.includes(f.id));
  const focused = useView((s) => s.focusedFrame === f.id);
  const viewing = useView((s) => s.historyViewing);
  const isViewedTouched = !!viewing?.frames.includes(f.id);
  const view = useViewApi();
  const reduced = useView((s) => s.reducedMotion);
  // V3-02 MO-CV-10: a size change (the size chip, Desktop → Phone) is a FLIP of the frame's body from the old size to
  // the new on glide; a second change retargets. Reduced motion: the new size at once.
  const ref = useRef<HTMLDivElement>(null);
  const size = useRef({ w: f.w, h: f.h });
  useLayoutEffect(() => {
    const was = size.current;
    size.current = { w: f.w, h: f.h };
    const body = ref.current?.querySelector<HTMLElement>(":scope > .ed-frame");
    if (!body || (was.w === f.w && was.h === f.h) || reduced) return;
    const r = body.getBoundingClientRect();
    if (!r.width || !r.height) return;
    void liquid.morph(body, { left: r.left, top: r.top, width: (r.width * was.w) / f.w, height: (r.height * was.h) / f.h }, { spring: "glide" });
  }, [f.w, f.h, reduced]);
  return (
    <div
      ref={ref}
      className="ed-fr"
      role="listitem"
      aria-label={f.draft ? `${f.name}, draft` : `${f.name}, ${f.route}`}
      data-frame={f.id}
      data-frame-name={f.name}
      data-selected={selected ? "" : undefined}
      data-focused={focused ? "" : undefined}
      data-viewing={isViewedTouched ? "" : undefined}
      data-viewing-dim={viewing?.frames.length && !isViewedTouched ? "" : undefined}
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
      <FrameAura frame={f} />
      <CompareSlider frameId={f.id} />
      <ViewingCover frame={f} />
      <FrameEdges frame={f} />
      {step !== undefined && <StepBadge frame={f} step={step} />}
    </div>
  );
});

/** V3-09 frame aura (`editing-live`) and bottom-left agent tag(s) (`agent-tag`) outside `.ed-frame` so the aura blooms past the edge. */
function FrameAura({ frame: f }: { frame: Frame }) {
  const run = useFrameAura(f.id);
  const writer = useSampleWriter(f.id);
  const aura: FrameAuraState | null =
    run?.state !== "open" && writer ? { state: "open", phase: "working", agent: writer, periodMs: AURA_WORK_MS, dim: false, tags: [] } : run;
  const wasOpen = useRef(false);
  useEffect(() => {
    const openNow = !!aura && aura.state === "open" && aura.tags.length > 0;
    if (openNow && !wasOpen.current) {
      const first = aura.tags[0]!;
      announce(`${first.agent} is working on ${f.name}`, false);
    }
    wasOpen.current = openNow;
  }, [aura, f.name]);
  if (!aura) return null;
  return (
    <>
      <div
        className="k-agent ed-aura"
        data-testid="editing-live"
        data-state={aura.state}
        data-agent={aura.agent}
        data-phase={aura.phase}
        data-dim={aura.dim ? "" : undefined}
        style={{ ["--ed-aura-dur" as string]: `${aura.periodMs}ms` } as CSSProperties}
        aria-hidden="true"
      />
      {aura.state === "open" && aura.tags.length > 0 && (
        <div className="ed-agenttags">
          {aura.tags.map((t) => {
            // "Claude Code editing this page". A teammate's run names them; your own says nothing more.
            const parts: string[] = t.who && t.who !== "You" ? [t.who] : [];
            if (t.simple) {
              const label = t.target && !/\.\w+$/.test(t.target) ? t.target : "this screen";
              parts.push(`Working on ${label}`);
            } else parts.push(t.state === "waiting" ? "waiting for you" : "editing this page");
            const rest = parts.join(" · ");
            return (
              <button
                key={t.runId}
                type="button"
                className="ed-agenttag"
                data-testid="agent-tag"
                data-run={t.runId}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => openFrameRun(t.runId)}
              >
                <span className="ed-line-mark" data-mark={t.state === "waiting" ? "need" : "running"} aria-hidden="true" />
                {t.avatar && (
                  <span className="v-av ed-agenttag-av" data-testid="agent-tag-avatar" aria-hidden="true">
                    {t.avatar}
                  </span>
                )}
                <b>{t.agent}</b>
                {rest && <span className="ed-agenttag-what">{rest}</span>}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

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
          toast("Flow deleted", newFlow ? { undo: () => newFlow(flow), redo: () => removeFlow?.(flow.id) } : {});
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
    // The world is its own layer only while it moves: kept one, the browser goes on stretching the picture it drew of the
    // pages at another zoom, and they stay blurred.
    let movedAt = 0;
    let layerTimer: ReturnType<typeof setTimeout> | null = null;
    const settleLayer = () => {
      const left = movedAt + WHEEL_IDLE_MS - performance.now();
      layerTimer = left > 0 ? setTimeout(settleLayer, left) : null;
      if (!layerTimer) world.current?.style.removeProperty("will-change");
    };
    const moving = () => {
      movedAt = performance.now();
      if (layerTimer) return;
      world.current?.style.setProperty("will-change", "transform");
      layerTimer = setTimeout(settleLayer, WHEEL_IDLE_MS);
    };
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
      moving();
      if (!raf) raf = requestAnimationFrame(write);
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
      if (connectorTimer) clearTimeout(connectorTimer);
      if (layerTimer) clearTimeout(layerTimer);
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
  /** The safe area now (V3-02): fit, ⇧2, F and the zoom keys aim at it. */
  safe: () => Insets;
}

/** The camera keys (V3-02 MO-CV-1): they retarget the camera spring, so they are not input that stops it first. */
function isCameraKey(e: KeyboardEvent): boolean {
  const mod = e.metaKey || e.ctrlKey;
  if (e.altKey) return false;
  if (e.shiftKey && !mod && (e.code === "Digit1" || e.key === "!" || e.code === "Digit2" || e.key === "@")) return true;
  if (!mod) return false;
  return (
    ["=", "+", "-", "_"].includes(e.key) ||
    ["Equal", "NumpadAdd", "Minus", "NumpadSubtract"].includes(e.code) ||
    (!e.shiftKey && (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0"))
  );
}

/** Wheel, pinch, drag, the marquee, the canvas menu and the camera keys on the canvas. */
function useCanvasInput({ view, root, marquee, frames, fit, motion, touched, openMenu, pointer, placeNote, docApi, safe }: CanvasInput) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const cam = () => view.getState().camera;
    const set = (c: Camera) => {
      touched.current = true;
      view.getState().setCamera(c, "user");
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
    let drag: { id: number; sx: number; sy: number; cam: Camera; moved: boolean; mode: "pan" | "marquee"; press: boolean } | null = null;
    // The pan's last moves (time, x, y), for the momentum when it is let go (V3-02 MO-CV-4).
    let trail: { t: number; x: number; y: number }[] = [];
    const hideMarquee = () => {
      const m = marquee.current;
      if (m) m.hidden = true;
      delete el.dataset.marquee;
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
        const ro = canMutateWhileViewing(!!view.getState().historyViewing, "select");
        if (!ro.ok) {
          toast(ro.reason);
          return;
        }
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
      // clears the selection when it does not move. Round a page open alone there is nothing to pick.
      const mode = button === 0 && !space && !view.getState().focusedFrame ? "marquee" : "pan";
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, cam: cam(), moved: false, mode, press: button === 0 && !space };
      trail = [];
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
        const t = performance.now();
        trail = [...trail.filter((p) => t - p.t < 80), { t, x: e.clientX, y: e.clientY }];
        return;
      }
      // The marquee, in canvas-element px, drawn outside React; the frames it touches are selected as it goes.
      const a = local({ clientX: drag.sx, clientY: drag.sy });
      const b = local(e);
      const m = marquee.current;
      // While it runs the canvas makes no room for the selection it picks (useSafeAreaCamera).
      el.dataset.marquee = "";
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
      const { moved, mode, press } = drag;
      if (!moved && mode === "marquee") view.getState().select(null);
      // Beside a page open alone, a click lets go of the element and the page stays open.
      else if (!moved && press) overlayLink(view)?.store.getState().select(null);
      drag = null;
      hideMarquee();
      delete el.dataset.panning;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // Not captured.
      }
      // A pan let go keeps its momentum (V3-02 MO-CV-4), then eases back inside the soft bounds if it is past them. A
      // pan held still before the release (no move in the last 80 ms) has none.
      if (moved && mode === "pan") {
        const t = performance.now();
        const recent = trail.filter((p) => t - p.t < 80);
        const a = recent[0];
        const b = recent[recent.length - 1];
        trail = [];
        if (a && b && b.t - a.t > 8) motion.coast((b.x - a.x) / (b.t - a.t), (b.y - a.y) / (b.t - a.t));
        else motion.settle();
      }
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
      // Any input stops a flight where it is (a modifier alone is not input yet). The camera keys retarget the camera
      // spring from where it is, keeping its velocity (V3-02 MO-CV-1).
      if (!MODIFIER_KEYS.has(e.key) && !isCameraKey(e)) motion.stop();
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
      // The zoom keys zoom about the safe area's centre and land inside the soft bounds, on the camera spring.
      const s = safe();
      const cx = s.left + (w - s.left - s.right) / 2;
      const cy = s.top + (h - s.top - s.bottom) / 2;
      // From the spring's target when one runs, so ⌘+ twice goes two steps.
      const base = () => motion.target() ?? cam();
      const glide = (c: Camera) => {
        touched.current = true;
        motion.glideTo(boundCamera(c, frameBounds(withDrawings(frames.current)), w, h));
      };
      if (mod && !e.shiftKey && !e.altKey && (e.key === "a" || e.key === "A")) {
        // Every page, and never the words of the panels around them.
        e.preventDefault();
        const { tool, draw, focusedFrame, selectMany } = view.getState();
        if (tool === "move" && draw === null && !focusedFrame) selectMany(frames.current.map((f) => f.id));
      } else if (e.shiftKey && !mod && !e.altKey && (e.code === "Digit1" || e.key === "!")) {
        e.preventDefault();
        touched.current = true;
        fit();
      } else if (e.shiftKey && !mod && !e.altKey && (e.code === "Digit2" || e.key === "@")) {
        // ⇧2: zoom to the selection; nothing selected, nothing to do.
        e.preventDefault();
        const { layers } = readScene(canvasScene().doc);
        const drawn = view
          .getState()
          .drawSelection.filter((r) => layers[r.id])
          .map((r) => canvasBox({ layers, children: {} }, r.id));
        const sel = [...selectedFrames(), ...drawn];
        if (sel.length) {
          touched.current = true;
          motion.glideTo(fitFrames(sel, w, h, s));
        }
      } else if (mod && !e.altKey && (e.key === "=" || e.key === "+" || e.code === "Equal" || e.code === "NumpadAdd")) {
        e.preventDefault();
        glide(stepCamera(base(), 1, w / 2, h / 2));
      } else if (mod && !e.altKey && (e.key === "-" || e.key === "_" || e.code === "Minus" || e.code === "NumpadSubtract")) {
        e.preventDefault();
        glide(stepCamera(base(), -1, w / 2, h / 2));
      } else if (mod && !e.altKey && !e.shiftKey && (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0")) {
        e.preventDefault();
        glide(zoomCameraTo(base(), 1, cx, cy));
      } else if (!mod && !e.altKey && !e.shiftKey && !e.repeat && (e.code === "KeyF" || e.key === "f" || e.key === "F")) {
        // F: fly to the selected frame (SH-2), fitted in the safe area at most at 100%; nothing selected, nothing happens.
        const id = view.getState().selected;
        const frame = id ? frames.current.find((f) => f.id === id) : undefined;
        if (!frame) return;
        e.preventDefault();
        view.getState().focusFrame(frame.id);
      } else if (placeNote && !mod && !e.altKey && !e.shiftKey && !e.repeat && e.code === "KeyN") {
        // N: a note where the pointer is (FR-16).
        e.preventDefault();
        placeNote();
      } else if (e.key === "Escape" && !view.getState().popover && view.getState().selectedConnector) {
        view.getState().selectConnector(null);
      } else if (e.key === "Escape" && !view.getState().popover && view.getState().focusedFrame) {
        // The first Esc shows all pages again (the page stays picked); the next picks nothing.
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
  }, [view, root, marquee, frames, fit, motion, touched, openMenu, pointer, placeNote, safe]);
}
