/**
 * OV-12 Sketch marks (master doc › E06 Overlay; the rules in sketch-marks.ts): with the Sketch tool on (P), a drag
 * over a live frame draws a mark in note orange (the kit's `.k-sketch`): a loop becomes a ring, a straight stroke an
 * arrow, anything else a scribble; a click types a word there instead (↵ or a click away keeps it, Esc drops it). Each attaches to the element under it and waits for the next prompt. Esc ends
 * Sketch, and the marks fade to 40% (`.k-sketch--faded`) until a run takes them (`takeSketchMarks`).
 *
 * While Sketch is on, a cover over the canvas takes the pointer (so a drag draws instead of selecting or panning;
 * Space-drag still pans). The live stroke and the marks are placed from the camera outside React, at most once per
 * animation frame (docs/polish.md, SY-6).
 */
import "@inspa/kit/canvas.css";
import "@inspa/kit/overlay.css";
import "./sketch.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { Frame } from "../doc.js";
import { useFrameCommands } from "../frames/facts.js";
import { useDoc, useViewApi } from "../stores.js";
import type { BoxTree } from "./hit.js";
import { arrowPath, makeMark, makeWord, scribblePath, sketchOf, type SketchMark, type SketchPoint } from "./sketch-marks.js";
import type { OverlayStore } from "./selection.js";
import { useSketchKeys } from "./useSketchKeys.js";

let seq = 0;

function MarkShape({ mark, frame, faded }: { mark: SketchMark; frame: Frame; faded: boolean }) {
  const cls = `k-sketch${faded ? " k-sketch--faded" : ""}`;
  const data = { "data-testid": "editor-sketch-mark", "data-kind": mark.kind, "data-target": mark.target?.name ?? "" };
  if (mark.kind === "word") {
    const [a] = mark.points as [SketchPoint];
    return (
      <span className={`${cls} k-sketch-word ed-sketch-word`} style={{ left: a.x, top: a.y }} {...data}>
        {mark.text}
      </span>
    );
  }
  if (mark.kind === "ring") {
    const [a, b] = mark.points as [SketchPoint, SketchPoint];
    return <span className={`${cls} k-sketch--ring ed-sketch-ring`} style={{ left: a.x, top: a.y, width: b.x - a.x, height: b.y - a.y }} {...data} />;
  }
  return (
    <svg className={`${cls} ed-sketch-svg`} width={frame.w} height={frame.h} viewBox={`0 0 ${frame.w} ${frame.h}`} {...data}>
      <path d={mark.kind === "arrow" ? arrowPath(mark.points) : scribblePath(mark.points)} />
    </svg>
  );
}

export function Sketch({ store, treeOf }: { store: OverlayStore; treeOf: (frameId: string) => BoxTree | undefined }) {
  const view = useViewApi();
  const sketch = sketchOf(store);
  useSketchKeys(store, sketch);
  const on = useStore(sketch, (s) => s.on);
  const marks = useStore(sketch, (s) => s.marks);
  const frames = useDoc((s) => s.frames);
  const framesRef = useRef(frames);
  const blankRef = useRef(useFrameCommands().blank);
  blankRef.current = useFrameCommands().blank;
  framesRef.current = frames;
  const layer = useRef<HTMLDivElement>(null);
  const live = useRef<SVGPathElement>(null);
  /** A word being typed: where it was clicked (in its frame, and on the screen). */
  const [word, setWord] = useState<{ frameId: string; at: SketchPoint; screen: SketchPoint } | null>(null);
  useEffect(() => {
    if (!on) setWord(null);
  }, [on]);
  const shown = new Set(marks.map((m) => m.frameId));
  const groups = frames.filter((f) => shown.has(f.id));

  // The marks' frames, placed from the camera: one transform per frame, and --k-zoom so strokes stay 2 px.
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el) return;
    let raf = 0;
    const draw = () => {
      raf = 0;
      const { x, y, zoom } = view.getState().camera;
      for (const g of el.querySelectorAll<HTMLElement>("[data-sketch-frame]")) {
        const f = framesRef.current.find((fr) => fr.id === g.dataset.sketchFrame);
        if (!f) continue;
        g.style.transform = `translate(${x + f.x * zoom}px, ${y + f.y * zoom}px) scale(${zoom})`;
        g.style.setProperty("--k-zoom", String(zoom));
      }
    };
    draw();
    const off = view.subscribe((v, prev) => {
      if (v.camera !== prev.camera && !raf) raf = requestAnimationFrame(draw);
    });
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [view, marks, frames]);

  // The pointer, while Sketch is on: a drag over a live frame draws; release makes the mark.
  useEffect(() => {
    const el = layer.current;
    const cover = el?.querySelector<HTMLElement>("[data-testid=editor-sketch-cover]");
    const root = el?.parentElement?.parentElement;
    if (!on || !el || !cover || !root) return;
    let stroke: { frame: Frame; pointerId: number; points: SketchPoint[]; screen: SketchPoint[] } | null = null;
    let raf = 0;
    const drawLive = () => {
      raf = 0;
      live.current?.setAttribute("d", stroke ? scribblePath(stroke.screen) : "");
    };
    const local = (e: PointerEvent) => {
      const r = cover.getBoundingClientRect();
      const { x, y, zoom } = view.getState().camera;
      const sx = e.clientX - r.left;
      const sy = e.clientY - r.top;
      return { screen: { x: sx, y: sy }, world: { x: (sx - x) / zoom, y: (sy - y) / zoom } };
    };
    const onDown = (e: PointerEvent) => {
      if ((e.button ?? 0) !== 0 || root.dataset.space !== undefined) return;
      e.stopPropagation();
      const p = local(e);
      const fs = framesRef.current;
      // Empty canvas: the sketch starts a blank draft there (once per press), and the next stroke draws on it.
      if (!fs.some((f) => p.world.x >= f.x && p.world.y >= f.y && p.world.x < f.x + f.w && p.world.y < f.y + f.h)) {
        void blankRef.current?.create?.({ x: p.world.x, y: p.world.y });
        return;
      }
      for (let k = fs.length - 1; k >= 0; k--) {
        const f = fs[k]!;
        // A draft frame takes strokes too: the sketch on it becomes a draft with Make this (#449).
        if ((!f.draft && !f.src) || p.world.x < f.x || p.world.y < f.y || p.world.x >= f.x + f.w || p.world.y >= f.y + f.h) continue;
        stroke = { frame: f, pointerId: e.pointerId, points: [{ x: p.world.x - f.x, y: p.world.y - f.y }], screen: [p.screen] };
        try {
          cover.setPointerCapture(e.pointerId);
        } catch {
          // No capture (a synthetic event): the moves still reach the cover.
        }
        return;
      }
    };
    const onMove = (e: PointerEvent) => {
      if (!stroke || e.pointerId !== stroke.pointerId) return;
      const p = local(e);
      stroke.points.push({ x: p.world.x - stroke.frame.x, y: p.world.y - stroke.frame.y });
      stroke.screen.push(p.screen);
      if (!raf) raf = requestAnimationFrame(drawLive);
    };
    const onUp = (e: PointerEvent) => {
      if (!stroke || e.pointerId !== stroke.pointerId) return;
      const s = stroke;
      stroke = null;
      drawLive();
      const mark = makeMark(`sk${++seq}`, s.frame.id, s.points, treeOf(s.frame.id));
      if (mark) sketch.getState().add(mark);
      // A click, not a stroke: type a word there.
      else setWord({ frameId: s.frame.id, at: s.points[0]!, screen: s.screen[0]! });
    };
    cover.addEventListener("pointerdown", onDown);
    cover.addEventListener("pointermove", onMove);
    cover.addEventListener("pointerup", onUp);
    cover.addEventListener("pointercancel", onUp);
    return () => {
      cover.removeEventListener("pointerdown", onDown);
      cover.removeEventListener("pointermove", onMove);
      cover.removeEventListener("pointerup", onUp);
      cover.removeEventListener("pointercancel", onUp);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [on, view, sketch, treeOf]);

  return (
    <div ref={layer} className="ed-sketch" data-testid="editor-sketch" data-on={on ? "" : undefined} data-marks={marks.length}>
      {groups.map((f) => (
        <div key={f.id} className="ed-sketch-frame" data-sketch-frame={f.id}>
          {marks
            .filter((m) => m.frameId === f.id)
            .map((m) => (
              <MarkShape key={m.id} mark={m} frame={f} faded={!on} />
            ))}
        </div>
      ))}
      {on && (
        <>
          <svg className="k-sketch ed-sketch-live" aria-hidden="true">
            <path ref={live} d="" />
          </svg>
          <div className="ed-sketch-cover" data-testid="editor-sketch-cover" />
          {word && (
            <input
              key={`${word.screen.x},${word.screen.y}`}
              className="k-sketch k-sketch-word ed-sketch-input"
              style={{ left: word.screen.x, top: word.screen.y }}
              aria-label="Sketch a word"
              placeholder="Type a word"
              data-testid="editor-sketch-input"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                else if (e.key === "Escape") {
                  e.currentTarget.value = "";
                  e.currentTarget.blur();
                }
                e.stopPropagation();
              }}
              onBlur={(e) => {
                const mark = makeWord(`sk${++seq}`, word.frameId, word.at, e.currentTarget.value, treeOf(word.frameId));
                if (mark) sketch.getState().add(mark);
                setWord(null);
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
