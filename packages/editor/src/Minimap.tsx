/**
 * The minimap (master doc › E03 Canvas, SH-5): 232 × 168 above the navigator. M or the navigator's map button opens
 * it, and it stays open until closed. It draws every frame at its place (drafts hatched, crashed screens outlined in
 * danger), your view in ink and teammates' views in their colours (`views`, fed by presence later, PP), and it never
 * scrolls: it scales to the whole content box (map-geometry.ts). A press jumps the camera there; dragging pans.
 *
 * The frames render in React (they change rarely). The view box follows the camera on every wheel event, so it is
 * written to the DOM from a store subscription, never through React (docs/polish.md). A drag is held to one camera
 * write per frame (master doc › E14 System, SY-6: no main-thread task over 50 ms during a drag or a camera move):
 * pointer moves only record where the pointer is, and the frame's callback moves the camera once.
 */
import { memo, useEffect, useMemo, useRef, type RefObject } from "react";
import type { Box, Camera } from "./doc.js";
import { centreOn, clipToMap, fromMap, MAP_INNER, mapFit, panByMap, toMap, viewBoxOf, type MapFit } from "./map-geometry.js";
import { useDoc, useSession, useViewApi } from "./stores.js";
import { tip } from "./surfaces/tips.js";

/** A teammate's view on the map: their camera's box in canvas px, in their place in the kit's colours. */
export interface MapView {
  id: string;
  name: string;
  color: 1 | 2 | 3 | 4;
  box: Box;
}

const NO_VIEWS: readonly MapView[] = [];
/** A press that moves less than this (screen px) is a click, not a drag. */
const CLICK_SLOP = 3;

export function Minimap({
  canvas,
  views = NO_VIEWS,
  hidden = false,
  onInput,
}: {
  canvas: RefObject<HTMLDivElement | null>;
  views?: readonly MapView[];
  /** ⌘\ hid all chrome: the map stays open, but slides away with the islands and takes no input. */
  hidden?: boolean;
  /** A press on the map, before it moves the camera: the canvas stops a flight or an ease where it is (SH-2). */
  onInput?: () => void;
}) {
  const view = useViewApi();
  const frames = useDoc((s) => s.frames);
  const you = useSession((s) => s.you?.name ?? null);
  const fit = useMemo(() => mapFit(frames), [frames]);
  const area = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLSpanElement>(null);
  // Read through a ref, so a new callback never re-binds the pointer listeners (and drops a drag) mid-drag.
  const input = useRef(onInput);
  input.current = onInput;

  // Your view box, written outside React: on every camera change and when the window resizes.
  useEffect(() => {
    const el = box.current;
    const root = canvas.current;
    if (!el || !root || !fit) return;
    let raf = 0;
    // A pan only moves the box: its size changes with the zoom, the window, or where the map's edge cuts it. Writing
    // only what changed keeps a pan to a transform, with no layout.
    let w = -1;
    let h = -1;
    // The window's size, read when it changes (after layout, in the observer), never in the frame's callback: there,
    // right after the canvas wrote its transform and grid, a read would force a style and layout pass.
    let vw = root.clientWidth;
    let vh = root.clientHeight;
    const write = () => {
      raf = 0;
      const b = clipToMap(toMap(viewBoxOf(view.getState().camera, vw, vh), fit));
      el.style.transform = `translate(${b.x}px, ${b.y}px)`;
      if (b.w !== w) el.style.width = `${(w = b.w)}px`;
      if (b.h !== h) el.style.height = `${(h = b.h)}px`;
    };
    const later = () => {
      if (!raf) raf = requestAnimationFrame(write);
    };
    write();
    let last = view.getState().camera;
    const off = view.subscribe((s) => {
      if (s.camera === last) return;
      last = s.camera;
      later();
    });
    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            vw = root.clientWidth;
            vh = root.clientHeight;
            later();
          })
        : null;
    ro?.observe(root);
    return () => {
      off();
      ro?.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [view, canvas, fit]);

  // Press to jump there, then drag to pan from it; a press on the view box drags it from where it is.
  useEffect(() => {
    const el = area.current;
    const root = canvas.current;
    if (!el || !root || !fit) return;
    let drag: { id: number; sx: number; sy: number; cam: Camera; moved: boolean; jump: { x: number; y: number } | null } | null = null;
    // The latest drag offset not yet applied, and the frame that applies it: however many moves the pointer sends in a
    // frame, the camera moves once.
    let pending: { dx: number; dy: number } | null = null;
    let raf = 0;
    const apply = () => {
      raf = 0;
      if (!drag || !pending) return;
      const { dx, dy } = pending;
      pending = null;
      view.getState().setCamera(panByMap(drag.cam, dx, dy, fit));
    };
    const local = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const jumpTo = (p: { x: number; y: number }) => {
      const at = fromMap(p.x, p.y, fit);
      const cam = centreOn(view.getState().camera, at.x, at.y, root.clientWidth, root.clientHeight);
      view.getState().setCamera(cam);
      return cam;
    };
    const onDown = (e: PointerEvent) => {
      if ((e.button ?? 0) !== 0) return;
      e.preventDefault();
      // A press on the map is input: a flight or an ease back stops here, so neither pulls the camera off the map's.
      input.current?.();
      const p = local(e);
      // Off the view box: jump there at once, and a drag goes on from there. On it: a drag moves it, and a press that
      // doesn't move still jumps (zoomed out, the view box can cover the whole map).
      const onBox = e.target instanceof Element && !!e.target.closest("[data-you]");
      const cam = onBox ? view.getState().camera : jumpTo(p);
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, cam, moved: false, jump: onBox ? p : null };
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // A synthetic pointer: moves over the map still pan.
      }
      el.dataset.dragging = "";
    };
    const onMove = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) < CLICK_SLOP) return;
      drag.moved = true;
      pending = { dx, dy };
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const onUp = (e: PointerEvent) => {
      if (!drag || drag.id !== e.pointerId) return;
      // The last move lands now, so the camera ends exactly where the pointer let go.
      if (raf) cancelAnimationFrame(raf);
      apply();
      if (!drag.moved && drag.jump) jumpTo(drag.jump);
      drag = null;
      delete el.dataset.dragging;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // Not captured.
      }
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
    };
  }, [view, canvas, fit]);

  return (
    <div
      className="e-isl ed-isl ed-minimap"
      role="group"
      aria-label="Minimap"
      data-testid="editor-minimap"
      data-hidden={hidden ? "" : undefined}
      inert={hidden}
    >
      <div ref={area} className="ed-map" style={{ width: MAP_INNER.w, height: MAP_INNER.h }} data-testid="editor-minimap-map">
        {fit && <MapFrames fit={fit} />}
        {fit &&
          views.map((v) => {
            const b = toMap(v.box, fit);
            return (
              <span
                key={v.id}
                className="ed-map-view"
                data-person={v.color}
                {...tip(v.name)}
                data-testid="editor-minimap-peer"
                style={{ transform: `translate(${b.x}px, ${b.y}px)`, width: b.w, height: b.h }}
              />
            );
          })}
        {fit && <span ref={box} className="ed-map-view ed-map-you" data-you="" data-testid="editor-minimap-view" />}
      </div>
      <span className="ed-map-cap">
        <span className="ed-map-who">{you ? `You · ${you}` : "You"}</span>
        <kbd className="ed-kbd">M</kbd>
      </span>
    </div>
  );
}

/** The frames on the map: renders only when the frames (or the fit they make) change. */
const MapFrames = memo(function MapFrames({ fit }: { fit: MapFit }) {
  const frames = useDoc((s) => s.frames);
  return (
    <>
      {frames.map((f) => {
        const b = toMap(f, fit);
        return (
          <span
            key={f.id}
            className="ed-map-fr"
            data-draft={f.draft ? "" : undefined}
            data-crashed={f.crashed ? "" : undefined}
            data-testid="editor-minimap-frame"
            style={{ transform: `translate(${b.x}px, ${b.y}px)`, width: b.w, height: b.h }}
          />
        );
      })}
    </>
  );
});
