/**
 * The minimap (master doc > E03 Canvas, SH-5), on the editor's map rules (@inspa/editor/pure map-geometry): 232 x 168
 * above the navigator. M or the navigator's map button opens it, and it stays open until closed. It draws every screen
 * at its place (drafts hatched), your view in ink, and it never scrolls: it scales to the whole content box. A press
 * jumps the camera there; dragging pans. The screens render in React (they change rarely); the view box follows the
 * camera on every move, written to the DOM from `subscribe`, never through React (docs/polish.md). A drag moves the
 * camera once per animation frame.
 */
import { centreOn, clipToMap, fromMap, MAP_INNER, mapFit, panByMap, toMap, viewBoxOf, type MapFit } from "@inspa/editor/pure";
import { memo, useEffect, useMemo, useRef } from "react";
import type { Bounds, Camera } from "./canvasModel.js";

/** A press that moves less than this (screen px) is a click, not a drag. */
const CLICK_SLOP = 3;

export interface MapBox extends Bounds {
  id: string;
  draft?: boolean;
}

export function CanvasMinimap({
  boxes,
  size,
  getCamera,
  subscribe,
  moveTo,
  onInput,
  you,
}: {
  boxes: readonly MapBox[];
  size: { w: number; h: number };
  getCamera: () => Camera;
  /** Calls `fn` with the camera each time it moves (a wheel, a drag, a flight); returns how to stop. */
  subscribe: (fn: (c: Camera) => void) => () => void;
  /** The camera to put on the canvas now (no React render until it rests). */
  moveTo: (c: Camera) => void;
  /** A press on the map: the canvas stops a flight where it is (E03 SH-2). */
  onInput?: () => void;
  you?: string | null;
}) {
  const fit = useMemo(() => mapFit(boxes), [boxes]);
  const area = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLSpanElement>(null);
  const win = useRef(size);
  win.current = size;
  const input = useRef(onInput);
  input.current = onInput;

  // Your view box, written outside React.
  useEffect(() => {
    const el = box.current;
    if (!el || !fit) return;
    let raf = 0;
    let latest = getCamera();
    const write = () => {
      raf = 0;
      const b = clipToMap(toMap(viewBoxOf(latest, win.current.w, win.current.h), fit));
      el.style.transform = `translate(${b.x}px, ${b.y}px)`;
      el.style.width = `${b.w}px`;
      el.style.height = `${b.h}px`;
    };
    write();
    const off = subscribe((c) => {
      latest = c;
      if (!raf) raf = requestAnimationFrame(write);
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [fit, getCamera, subscribe, size.w, size.h]);

  // Press to jump there, then drag to pan from it; a press on the view box drags it from where it is.
  useEffect(() => {
    const el = area.current;
    if (!el || !fit) return;
    let drag: { id: number; sx: number; sy: number; cam: Camera; moved: boolean; jump: { x: number; y: number } | null } | null = null;
    let pending: { dx: number; dy: number } | null = null;
    let raf = 0;
    const apply = () => {
      raf = 0;
      if (!drag || !pending) return;
      const { dx, dy } = pending;
      pending = null;
      moveTo(panByMap(drag.cam, dx, dy, fit));
    };
    const local = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const jumpTo = (p: { x: number; y: number }) => {
      const at = fromMap(p.x, p.y, fit);
      const cam = centreOn(getCamera(), at.x, at.y, win.current.w, win.current.h);
      moveTo(cam);
      return cam;
    };
    const onDown = (e: PointerEvent) => {
      if ((e.button ?? 0) !== 0) return;
      e.preventDefault();
      input.current?.();
      const p = local(e);
      const onBox = e.target instanceof Element && !!e.target.closest("[data-you]");
      const cam = onBox ? getCamera() : jumpTo(p);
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
  }, [fit, getCamera, moveTo]);

  return (
    <div className="v-isl v-minimap ip-minimap" role="group" aria-label="Minimap" data-testid="canvas-minimap">
      <div ref={area} className="ip-map" style={{ width: MAP_INNER.w, height: MAP_INNER.h }} data-testid="canvas-minimap-map">
        {fit && <MapScreens boxes={boxes} fit={fit} />}
        {fit && <span ref={box} className="ip-map-view ip-map-you" data-you="" data-testid="canvas-minimap-view" />}
      </div>
      <span className="ip-map-cap">
        <span className="ip-map-who">{you ? `You · ${you}` : "You"}</span>
        <kbd className="ip-kbd">M</kbd>
      </span>
    </div>
  );
}

const MapScreens = memo(function MapScreens({ boxes, fit }: { boxes: readonly MapBox[]; fit: MapFit }) {
  return (
    <>
      {boxes.map((f) => {
        const b = toMap(f, fit);
        return <span key={f.id} className="ip-map-fr" data-draft={f.draft ? "" : undefined} data-testid="canvas-minimap-screen" style={{ transform: `translate(${b.x}px, ${b.y}px)`, width: b.w, height: b.h }} />;
      })}
    </>
  );
});
