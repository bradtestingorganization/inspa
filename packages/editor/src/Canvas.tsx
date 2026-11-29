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
 * Input (docs/polish.md, "Wheel/pinch zoom: camera about the pointer, direct"): the wheel pans, ⌘/Ctrl + wheel or a
 * pinch zooms about the pointer; Space-drag, a middle-button drag or a drag on the empty canvas pans; ⇧1 fits every
 * frame, ⌘/Ctrl + = and − zoom, ⌘/Ctrl + 0 goes to 100%. A press on a frame selects it, on the canvas clears the
 * selection, and so does Escape. Frames are shielded in this slice: the pointer and the wheel reach the canvas, not
 * the app inside (picking inside a frame comes with the inspector).
 */
import { memo, useCallback, useEffect, useRef } from "react";
import { arrowBetween, chromeScale, fitCamera, zoomAt, type Camera, type Frame } from "./doc.js";
import { FrameBody, LodProvider, useLevelOfDetail } from "./FrameBody.js";
import { OverlayLayer } from "./overlay/OverlayLayer.js";
import { overlayHandled } from "./overlay/selection.js";
import type { SnapshotSource } from "./snapshots.js";
import { useDoc, useView, useViewApi } from "./stores.js";
import type { ViewStore } from "./view.js";

/** One step of ⌘= / ⌘−. */
const ZOOM_STEP = 1.25;
/** The dots of the canvas, every 20 canvas px at 100%; never closer than this on screen. */
const GRID = 20;
const MIN_GRID = 10;
/** A press that moves less than this is a click (select), not a pan. */
const CLICK_SLOP = 4;

export function Canvas({ snapshots }: { snapshots?: SnapshotSource }) {
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const arrows = useDoc((s) => s.arrows);
  const loaded = useDoc((s) => s.loaded);
  const root = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);

  useCameraWriter(view, root, world);
  // Level of detail (SH-3, lod.ts): which frames are blocks, snapshots or live, from the camera subscription.
  const lod = useLevelOfDetail(root, snapshots);

  const fit = useCallback(() => {
    const el = root.current;
    if (!el) return;
    view.getState().setCamera(fitCamera(frames, el.clientWidth, el.clientHeight));
  }, [frames, view]);

  // The frames' first arrival fits them in the window, once: after that the camera is the person's.
  useEffect(() => {
    if (!loaded || !frames.length || view.getState().placed) return;
    fit();
  }, [loaded, frames, fit, view]);

  useCanvasInput(view, root, fit);

  const byId = new Map(frames.map((f) => [f.id, f]));
  return (
    <div ref={root} className="ed-canvas" role="region" aria-label="Canvas" data-testid="editor-canvas">
      <div ref={world} className="ed-world" data-testid="editor-world">
        {arrows.map((a) => {
          const from = byId.get(a.from);
          const to = byId.get(a.to);
          const path = from && to ? arrowBetween(from, to) : null;
          if (!path) return null;
          return (
            <div
              key={`${a.from}>${a.to}`}
              className="ed-flow"
              aria-hidden="true"
              data-testid="editor-flow"
              data-from={a.from}
              data-to={a.to}
              style={{
                left: path.x,
                top: path.y,
                // Width and turn in editor.css, so an end at a header moves with --ed-chrome (arrowEnds): no render per zoom.
                ["--ed-len" as string]: path.length,
                ["--ed-t0" as string]: path.trimStart,
                ["--ed-t1" as string]: path.trimEnd,
                ["--ed-a" as string]: `${path.angle}rad`,
              }}
            />
          );
        })}
        <LodProvider value={lod}>
          {frames.map((f) => (
            <FrameView key={f.id} frame={f} />
          ))}
        </LodProvider>
      </div>
      <OverlayLayer />
      {loaded && frames.length === 0 && (
        <p className="ed-canvas-empty" data-testid="editor-canvas-empty">
          No screens on the canvas yet.
        </p>
      )}
      <ZoomIsland onFit={fit} />
    </div>
  );
}

/** One screen: its header above it, and under it the frame at its level of detail. Renders only when it or its selection changes. */
const FrameView = memo(function FrameView({ frame: f }: { frame: Frame }) {
  const selected = useView((s) => s.selected === f.id);
  return (
    <div
      className="ed-fr"
      role="group"
      aria-label={f.draft ? `${f.name}, draft` : `${f.name}, ${f.route}`}
      data-frame={f.id}
      data-selected={selected ? "" : undefined}
      data-testid="editor-frame"
      style={{ left: f.x, top: f.y, width: f.w, height: f.h, ["--ed-w" as string]: f.w }}
    >
      <div className="ed-fh" data-testid="editor-frame-header">
        <b>{f.name}</b>
        {f.draft ? (
          <span className="ed-badge ed-badge--draft" data-testid="editor-frame-draft">
            Draft
          </span>
        ) : (
          <span className="m">{f.route}</span>
        )}
      </div>
      <FrameBody frame={f} />
    </div>
  );
});

/** The zoom island, bottom right: the zoom in percent and Fit. Renders only when the rounded percentage changes. */
function ZoomIsland({ onFit }: { onFit: () => void }) {
  const pct = useView((s) => Math.round(s.camera.zoom * 100));
  const hidden = useView((s) => s.chromeHidden);
  return (
    <div className="e-isl ed-br ed-isl" role="group" aria-label="Zoom" data-testid="editor-zoom" data-hidden={hidden ? "" : undefined} inert={hidden}>
      <span className="e-name ed-zoom" data-testid="editor-zoom-pct" aria-label={`Zoom ${pct}%`}>
        {pct}%
      </span>
      <button
        type="button"
        className="ip-kit-btn ip-kit-btn--ghost ip-kit-btn--sm"
        title="Zoom to fit (⇧1)"
        aria-keyshortcuts="Shift+1"
        data-testid="editor-fit"
        onClick={onFit}
      >
        Fit
      </button>
    </div>
  );
}

/** Writes the camera to the world layer and the canvas grid, outside React, once per animation frame at most. */
function useCameraWriter(view: ViewStore, root: React.RefObject<HTMLDivElement | null>, world: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    let raf = 0;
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
      let g = GRID * zoom;
      while (g < MIN_GRID) g *= 2;
      r.style.backgroundSize = `${g}px ${g}px`;
      r.style.backgroundPosition = `${x}px ${y}px`;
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
    };
  }, [view, root, world]);
}

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
}

/** The controls Space presses (a button, a menu item...): the canvas never takes that press from them. */
const CONTROL =
  "button, a[href], summary, [role=button], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=tab], [role=switch], [role=checkbox], [role=radio]";

function isControl(t: EventTarget | null): boolean {
  return typeof Element !== "undefined" && t instanceof Element && !!t.closest(CONTROL);
}

/** Wheel, pinch, drag and the camera keys on the canvas. */
function useCanvasInput(view: ViewStore, root: React.RefObject<HTMLDivElement | null>, fit: () => void) {
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const cam = () => view.getState().camera;
    const set = (c: Camera) => view.getState().setCamera(c);
    let space = false;
    // Space went down on a focused control (it stays the control's: the browser presses it on keyup), and whether a
    // Space-drag has panned since, in which case the keyup is the canvas's and the control must not fire.
    let spaceOnControl = false;
    let spacePanned = false;

    // Not passive: ⌘/Ctrl + wheel (and a pinch, which the browser sends as one) must not zoom the page.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      const c = cam();
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        set(zoomAt(c, Math.exp(-Math.max(-50, Math.min(50, dy)) * 0.01), e.clientX - r.left, e.clientY - r.top));
      } else {
        set({ ...c, x: c.x - dx, y: c.y - dy });
      }
    };

    // A pan in progress: where it started, and whether it has moved past a click yet.
    let drag: { id: number; sx: number; sy: number; cam: Camera; moved: boolean; clears: boolean } | null = null;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || t.closest(".ed-isl, .ed-pop, button, a, input, textarea")) return;
      const frame = t.closest<HTMLElement>("[data-frame]")?.dataset.frame ?? null;
      // jsdom sends pointer events without a button; a browser always says which.
      const button = e.button ?? 0;
      if (button === 0 && frame && !space) {
        // The overlay selected an element in the frame (and the frame with it).
        if (!overlayHandled(e)) view.getState().select(frame);
        return;
      }
      if (button !== 0 && button !== 1) return;
      e.preventDefault();
      if (space) spacePanned = true;
      // A plain press on the empty canvas that does not move clears the selection; Space and the middle button only pan.
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, cam: cam(), moved: false, clears: button === 0 && !space && !frame };
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // No such pointer (a synthetic event): the pan still follows moves over the canvas.
      }
      el.dataset.panning = "";
    };
    const onMove = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) < CLICK_SLOP) return;
      drag.moved = true;
      set({ ...drag.cam, x: drag.cam.x + dx, y: drag.cam.y + dy });
    };
    const onUp = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      if (!drag.moved && drag.clears) view.getState().select(null);
      drag = null;
      delete el.dataset.panning;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // Not captured.
      }
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e.target)) return;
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
      const centre = (c: Camera, f: number) => zoomAt(c, f, el.clientWidth / 2, el.clientHeight / 2);
      if (e.shiftKey && !mod && (e.code === "Digit1" || e.key === "!")) {
        e.preventDefault();
        fit();
      } else if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        set(centre(cam(), ZOOM_STEP));
      } else if (mod && (e.key === "-" || e.key === "_")) {
        e.preventDefault();
        set(centre(cam(), 1 / ZOOM_STEP));
      } else if (mod && e.key === "0") {
        e.preventDefault();
        set(centre(cam(), 1 / cam().zoom));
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
    document.addEventListener("keydown", onKey);
    document.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [view, root, fit]);
}
