/**
 * Drawing on the empty canvas (Ink v8, change list H3; the model is ./sketchCanvasModel.ts). The dock's Pen (or P on
 * the canvas) turns the sketch tool on; 1–4 pick Pen, Box, Arrow and Note as in the editor's sketch tool, ⌘Z takes
 * back the last mark and Esc (or Done) leaves the tool. Press and drag on empty canvas and the stroke is drawn in
 * canvas coordinates (it pans and zooms with the canvas); when it ends it lands in a sketch frame: the one it started
 * in (or next to), else a new 1200 × 760 sketch on dotted paper made around where it started, in Scratch.
 *
 * A sketch's header has its name, its mark count, **Draft** (its closed shapes become a draft's blocks, to name and
 * Build), **Build** (the same blocks, plus where everything is and what the notes and arrows say, go to the agent as
 * the new screen's prompt, as a draft's Build does, with the sketch itself as an image: ./sketchImage.ts; a thumbnail
 * beside Build shows what is sent) and Delete. `useCanvasSketch` gives the canvas what it needs: a
 * pointer-down handler to run before its own, the layer to draw inside the zoomed layer, and the tool bar.
 */
import { type PointerEvent as ReactPointerEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { dropItems, type WorkspaceDoc } from "./canvasModel.js";
import { arrowFrom, arrowHead, badgeAt, boxFrom, DRAW_TOOLS, type DrawTool, type Mark, MAX_NOTE_TEXT, penFrom, type Point } from "@inspa/editor";
import { Icon } from "./Icon.js";
import { ghost } from "./motion.js";
import { removeItem, type ScratchItem, updateItem, withScratch } from "./scratchModel.js";
import { addSketchMark, isSketch, sketchAt, sketchPrompt, sketchSummary, sketchToDraft, undoSketchMark } from "./sketchCanvasModel.js";
import { renderSketchImage, type SketchAttachment, sketchScene } from "./sketchImage.js";

/** A mark being drawn, in canvas coordinates. */
type Stroke = { kind: "pen"; points: Point[] } | { kind: "box" | "arrow"; from: Point; to: Point };

export interface UseCanvasSketchOptions {
  doc: WorkspaceDoc;
  zoom: number;
  /** Canvas coordinates of a pointer position. */
  toCanvas: (clientX: number, clientY: number) => Point;
  /** A layout change Undo can take back (the canvas's `change`). */
  change: (next: WorkspaceDoc) => void;
  /** Space is held: the pointer pans, it doesn't draw. */
  panning?: () => boolean;
  /** Build a sketch: the agent writes a new route from this prompt (and the sketch's image, when it could be drawn). Omitted = no Build. */
  onBuild?: ((prompt: string, name?: string, sketch?: SketchAttachment) => void) | undefined;
  /** Something else has the keyboard (the omnibar, Present): P and 1–4 are left alone. */
  blocked?: boolean;
  /** The canvas's drag callbacks for a sketch (CanvasSketches). */
  onItemDrag?: (id: string, dx: number, dy: number) => void;
  onItemDragEnd?: () => void;
  onItemDrop?: (id: string, dx: number, dy: number) => void;
}

export interface CanvasSketchUi {
  /** The tool picked while sketching, or null when the Pen is off. */
  tool: DrawTool | null;
  active: boolean;
  toggle: () => void;
  setTool: (t: DrawTool | null) => void;
  /** Runs before the canvas's own pointer-down: with the Pen on, a press on empty canvas (or a sketch) draws. */
  onPointerDownCapture: (e: ReactPointerEvent) => void;
  /**
   * The sketches and the mark being drawn, inside the zoomed layer, with the Scratch items as the canvas shows them (a
   * drag applied; omitted = as saved). A function, so the canvas draws it mid-drag without rendering itself (#15).
   */
  layer: (shown?: readonly ScratchItem[]) => ReactNode;
  /** The tool bar while sketching, over the canvas. */
  bar: ReactNode;
}

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

export function useCanvasSketch(o: UseCanvasSketchOptions): CanvasSketchUi {
  const [tool, setTool] = useState<DrawTool | null>(null);
  const [stroke, setStroke] = useState<Stroke | null>(null);
  const [note, setNote] = useState<{ at: Point; sketch: string | null } | null>(null);
  const live = useRef(o);
  live.current = o;
  const toolRef = useRef(tool);
  toolRef.current = tool;
  /** The sketch last drawn in: ⌘Z takes its last mark back first. */
  const last = useRef<string | null>(null);
  const drawing = useRef<{ s: Stroke; sketch: string | null; stop: () => void } | null>(null);
  useEffect(() => () => drawing.current?.stop(), []);
  useEffect(() => {
    if (tool) return;
    drawing.current?.stop();
    setStroke(null);
    setNote(null);
  }, [tool]);

  const items = o.doc.scratch ?? [];
  const commit = (sketch: string | null, mark: Mark | null) => {
    if (!mark) return;
    const { doc, change } = live.current;
    const r = addSketchMark(doc.scratch ?? [], sketch, mark);
    last.current = r.id;
    const next = withScratch(doc, r.items);
    // A sketch started inside a section is in it (the drop rule, the Canvas grouping docs page).
    change(sketch === null && r.id && !(doc.scratch ?? []).some((i) => i.id === r.id) ? dropItems(next, { scratch: [r.id] }) : next);
  };
  const undo = (): boolean => {
    const { doc, change } = live.current;
    const r = undoSketchMark(doc.scratch ?? [], last.current);
    if (!r.id) return false;
    last.current = r.id;
    change(withScratch(doc, r.items));
    return true;
  };

  // P toggles the Pen; while it is on 1–4 pick the mark, ⌘Z takes back the last one and Esc leaves the tool.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (live.current.blocked || e.defaultPrevented || isTyping(e.target) || (e.target as HTMLElement | null)?.closest?.("[role=dialog]")) return;
      const k = e.key.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;
      if (toolRef.current && mod && k === "z" && !e.shiftKey && !e.altKey) {
        if (!undo()) return; // no mark to take back: the canvas's own Undo
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (mod || e.altKey) return;
      if (k === "p" && !e.shiftKey) {
        e.preventDefault();
        setTool((t) => (t ? null : "pen"));
      } else if (toolRef.current && /^[1-4]$/.test(e.key)) {
        e.preventDefault();
        setTool(DRAW_TOOLS[Number(e.key) - 1]!.id);
      } else if (toolRef.current && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setTool(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const onPointerDownCapture = (e: ReactPointerEvent) => {
    const t = toolRef.current;
    if (!t || e.button !== 0 || e.shiftKey || live.current.panning?.()) return;
    const el = e.target as HTMLElement;
    const body = el.closest<HTMLElement>("[data-sketch-body]");
    // Empty canvas: the canvas itself, its layer, a group's area, or a sketch's paper. Anything else keeps its own click.
    if (!body && el !== e.currentTarget && !el.matches(".ip-canvas-layer, .ip-section, .ip-canvas-empty")) return;
    e.preventDefault();
    e.stopPropagation();
    const p = live.current.toCanvas(e.clientX, e.clientY);
    const sketch = body?.dataset.sketchBody ?? sketchAt(live.current.doc.scratch ?? [], p)?.id ?? null;
    if (t === "note") {
      setNote({ at: p, sketch });
      return;
    }
    drawing.current?.stop();
    // The canvas keeps the pointer while drawing, so a stroke that crosses a live screen's frame isn't lost to it.
    try {
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    } catch {
      /* not supported (tests) */
    }
    const move = (ev: PointerEvent) => {
      const cur = drawing.current;
      if (!cur) return;
      const q = live.current.toCanvas(ev.clientX, ev.clientY);
      cur.s = cur.s.kind === "pen" ? { kind: "pen", points: [...cur.s.points, q] } : { ...cur.s, to: q };
      setStroke(cur.s);
    };
    const up = (ev: PointerEvent) => {
      const cur = drawing.current;
      stop();
      if (!cur) return;
      const q = live.current.toCanvas(ev.clientX, ev.clientY);
      const d = cur.s;
      commit(cur.sketch, d.kind === "pen" ? penFrom([...d.points, q]) : d.kind === "box" ? boxFrom(d.from, q) : arrowFrom(d.from, q));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", stop);
      drawing.current = null;
      setStroke(null);
    };
    const s: Stroke = t === "pen" ? { kind: "pen", points: [p] } : { kind: t, from: p, to: p };
    drawing.current = { s, sketch, stop };
    setStroke(s);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", stop);
  };

  const target = items.find((i) => i.id === last.current && isSketch(i));
  const sum = target ? sketchSummary(target) : null;
  const onBuild = o.onBuild;
  const layer = (shown?: readonly ScratchItem[]) => (
    <>
      <CanvasSketches
        items={shown ?? items}
        zoom={o.zoom}
        active={!!tool}
        onDrag={o.onItemDrag}
        onDragEnd={o.onItemDragEnd}
        onDrop={o.onItemDrop}
        onChange={(next) => o.change(withScratch(o.doc, next))}
        {...(onBuild
          ? {
              onBuild: (s: ScratchItem, sketch?: SketchAttachment) => {
                // As a draft's Build: a ghost of the sketch lifts and drops away as it goes to the agent to become code.
                void ghost(document.querySelector(`[data-scratch="${s.id}"]`));
                onBuild(sketchPrompt(s), s.name?.trim() || undefined, sketch);
                const { doc, change } = live.current;
                change(withScratch(doc, removeItem(doc.scratch ?? [], s.id)));
              },
            }
          : {})}
      />
      {stroke && (
        <svg className="ip-sketch-live" aria-hidden="true" width="1" height="1" data-testid="sketch-live">
          <MarkShape m={stroke} />
        </svg>
      )}
      {note && (
        <NoteField
          at={note.at}
          zoom={o.zoom}
          onDone={(text) => {
            const n = note;
            setNote(null);
            if (text.trim()) commit(n.sketch, { kind: "note", at: n.at, text: text.trim().slice(0, MAX_NOTE_TEXT) });
          }}
        />
      )}
    </>
  );
  const bar = tool ? (
    <div className="ip-sketch-bar" role="toolbar" aria-label="Sketch with" data-testid="sketch-bar" onPointerDown={(e) => e.stopPropagation()}>
      <span className="ip-seg" role="group" aria-label="Mark">
        {DRAW_TOOLS.map((d, i) => (
          <button key={d.id} type="button" className="ip-toggle" aria-pressed={tool === d.id} title={`${d.title} (${i + 1})`} onClick={() => setTool(d.id)}>
            {d.label}
          </button>
        ))}
      </span>
      <span className="ip-sketch-hint" data-testid="sketch-hint">
        {sum && sum.marks
          ? `${target!.name ?? "Sketch"} · ${sum.marks} mark${sum.marks === 1 ? "" : "s"}${sum.boxes ? ` · ${sum.boxes === 1 ? "1 box becomes a block" : `${sum.boxes} boxes become blocks`}` : ""}`
          : "Draw on empty canvas: a sketch starts where you draw. Boxes become blocks."}
      </span>
      <button
        type="button"
        className="ip-toggle"
        disabled={!items.some((i) => isSketch(i) && i.marks?.length)}
        onClick={() => undo()}
        title="Undo the last mark (⌘Z / Ctrl+Z)"
      >
        Undo
      </button>
      <button type="button" className="ip-toggle" onClick={() => setTool(null)} title="Stop sketching (Esc)">
        Done
      </button>
    </div>
  ) : null;
  return { tool, active: !!tool, toggle: () => setTool((t) => (t ? null : "pen")), setTool, onPointerDownCapture, layer, bar };
}

/** A note being typed on the canvas: Enter (or leaving it) places it, Esc drops it. */
function NoteField({ at, zoom, onDone }: { at: Point; zoom: number; onDone: (text: string) => void }) {
  const done = useRef(false);
  const finish = (text: string) => {
    if (done.current) return;
    done.current = true;
    onDone(text);
  };
  return (
    <input
      autoFocus
      className="ip-sketch-note-input"
      data-testid="sketch-note-input"
      aria-label="Note on the sketch"
      placeholder="Type, then Enter"
      maxLength={MAX_NOTE_TEXT}
      style={{ left: at.x, top: at.y, transform: `scale(${1 / Math.max(zoom, 0.25)})` }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish((e.target as HTMLInputElement).value);
        else if (e.key === "Escape") finish("");
      }}
      onBlur={(e) => finish(e.target.value)}
    />
  );
}

/** One mark as SVG, in its own coordinates (strokes keep one width on screen whatever the zoom). */
function MarkShape({ m }: { m: Mark | Stroke }) {
  if (m.kind === "pen") return <polyline points={m.points.map((p) => `${p.x},${p.y}`).join(" ")} vectorEffect="non-scaling-stroke" />;
  if (m.kind === "box") {
    const b = "from" in m ? boxFrom(m.from, m.to) : m;
    return b ? <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={4} vectorEffect="non-scaling-stroke" /> : null;
  }
  if (m.kind === "arrow") {
    const [a, b] = arrowHead(m.from, m.to, 16);
    return (
      <g>
        <line x1={m.from.x} y1={m.from.y} x2={m.to.x} y2={m.to.y} vectorEffect="non-scaling-stroke" />
        <polyline points={`${a.x},${a.y} ${m.to.x},${m.to.y} ${b.x},${b.y}`} vectorEffect="non-scaling-stroke" />
      </g>
    );
  }
  return null;
}

export interface CanvasSketchesProps {
  items: readonly ScratchItem[];
  zoom: number;
  /** The Pen is on: the paper takes the pointer (drawing), the header still drags. */
  active: boolean;
  onChange: (items: ScratchItem[]) => void;
  /** Build a sketch into a new screen, with its image (omitted when it couldn't be drawn); omitted = no Build. */
  onBuild?: ((s: ScratchItem, sketch?: SketchAttachment) => void) | undefined;
  /** Draw a sketch's image (tests); default ./sketchImage.ts's `renderSketchImage`. */
  renderImage?: ((s: ScratchItem, items: readonly ScratchItem[]) => Promise<SketchAttachment>) | undefined;
  /** The canvas shows the drag, as CanvasScratch's (`items` come moved; the Canvas grouping docs page). */
  onDrag?: ((id: string, dx: number, dy: number) => void) | undefined;
  onDragEnd?: (() => void) | undefined;
  onDrop?: ((id: string, dx: number, dy: number) => void) | undefined;
}

/** The sketch frames, in canvas coordinates inside the zoomed layer: dotted paper, the marks, and a header. */
export function CanvasSketches({ items, zoom, active, onChange, onBuild, renderImage = defaultRender, onDrag, onDragEnd, onDrop }: CanvasSketchesProps) {
  const [drag, setDrag] = useState<{ id: string; dx: number; dy: number } | null>(null);
  /** Each sketch's last drawn image, by sketch id, with the scene it was drawn from: Build sends it if nothing changed since. */
  const [drawn, setDrawn] = useState<Record<string, { key: string; att: SketchAttachment } | undefined>>({});
  const [building, setBuilding] = useState<string | null>(null);
  // What each sketch would draw now (its image is drawn again only when this changes); not redone while a stroke is drawn.
  const keys = useMemo(() => new Map(items.filter(isSketch).map((s) => [s.id, JSON.stringify(sketchScene(s, items).ops)])), [items]);
  const keyOf = (s: ScratchItem) => keys.get(s.id) ?? "";
  const imageFor = async (s: ScratchItem): Promise<SketchAttachment | undefined> => {
    const have = drawn[s.id];
    if (have && have.key === keyOf(s)) return have.att;
    try {
      return await renderImage(s, items);
    } catch {
      return undefined; // no canvas here: the words still go
    }
  };
  const build = (s: ScratchItem) => {
    if (!onBuild || building) return;
    setBuilding(s.id);
    void imageFor(s).then((att) => {
      setBuilding(null);
      onBuild(s, att);
    });
  };
  const grab = useRef<{ id: string; sx: number; sy: number; dx: number; dy: number } | null>(null);
  const chrome = 1 / Math.max(zoom, 0.25);
  const down = (id: string) => (e: ReactPointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("input, button")) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    grab.current = { id, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0 };
  };
  const move = (e: ReactPointerEvent) => {
    const g = grab.current;
    if (!g) return;
    g.dx = (e.clientX - g.sx) / zoom;
    g.dy = (e.clientY - g.sy) / zoom;
    if (onDrag) onDrag(g.id, g.dx, g.dy);
    else setDrag({ id: g.id, dx: g.dx, dy: g.dy });
  };
  const up = () => {
    const g = grab.current;
    grab.current = null;
    if (g && (Math.round(g.dx) || Math.round(g.dy))) {
      const s = items.find((i) => i.id === g.id);
      if (onDrop) onDrop(g.id, g.dx, g.dy);
      else if (s) onChange(updateItem(items, g.id, { x: Math.round(s.x + g.dx), y: Math.round(s.y + g.dy) }));
    } else onDragEnd?.();
    setDrag(null);
  };
  const stop = (e: ReactPointerEvent) => e.stopPropagation();
  return (
    <>
      {items.filter(isSketch).map((s) => {
        const at = drag?.id === s.id ? { left: s.x + drag.dx, top: s.y + drag.dy } : { left: s.x, top: s.y };
        const sum = sketchSummary(s);
        const marks = s.marks ?? [];
        return (
          <div
            key={s.id}
            className="ip-sketch"
            data-testid="canvas-sketch-frame"
            data-scratch={s.id}
            data-marks={marks.length}
            data-active={active || undefined}
            style={{ ...at, width: s.w, height: s.h }}
          >
            <div className="ip-sketch-head" style={{ transform: `scale(${chrome})` }} onPointerDown={down(s.id)} onPointerMove={move} onPointerUp={up}>
              <Icon name="draw" />
              <input
                className="ip-sketch-name"
                aria-label="Sketch name"
                defaultValue={s.name ?? ""}
                key={s.name}
                onPointerDown={stop}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
                onBlur={(e) => e.target.value.trim() && e.target.value !== (s.name ?? "") && onChange(updateItem(items, s.id, { name: e.target.value.trim() }))}
              />
              <span className="ip-sketch-meta">
                Sketch · {sum.marks} mark{sum.marks === 1 ? "" : "s"}
              </span>
              <span className="ip-kind-badge">Scratch</span>
              <button
                type="button"
                className="ip-toggle"
                data-testid="sketch-to-draft"
                disabled={!sum.boxes}
                title={
                  sum.boxes
                    ? `Turn the ${sum.boxes} closed shape${sum.boxes === 1 ? "" : "s"} into a draft's blocks, in the same places, to name them and Build`
                    : "Draw a box (or circle an area) for each part of the screen first"
                }
                onPointerDown={stop}
                onClick={() => onChange(items.map((i) => (i.id === s.id ? sketchToDraft(s) : i)))}
              >
                Draft
              </button>
              {onBuild && sum.marks > 0 && (
                <SketchThumb
                  sketch={s}
                  sceneKey={keyOf(s)}
                  have={drawn[s.id]}
                  render={() => renderImage(s, items)}
                  onDrawn={(key, att) => setDrawn((d) => ({ ...d, [s.id]: { key, att } }))}
                />
              )}
              {onBuild && (
                <button
                  type="button"
                  className="ip-submit"
                  data-testid="sketch-build"
                  disabled={!sum.marks || building === s.id}
                  title={
                    sum.boxes
                      ? `Build a screen from this sketch: ${sum.boxes} box${sum.boxes === 1 ? "" : "es"} become blocks, in the same places`
                      : "Build a screen from this sketch"
                  }
                  onPointerDown={stop}
                  onClick={() => build(s)}
                >
                  Build
                </button>
              )}
              <button
                type="button"
                className="ip-icon-btn"
                aria-label={`Delete ${s.name ?? "the sketch"}`}
                data-testid="sketch-delete"
                onPointerDown={stop}
                onClick={() => onChange(removeItem(items, s.id))}
              >
                <Icon name="close" />
              </button>
            </div>
            <div className="ip-sketch-body" data-sketch-body={s.id}>
              <svg className="ip-sketch-svg" aria-hidden="true" width={s.w} height={s.h} viewBox={`0 0 ${s.w} ${s.h}`}>
                <defs>
                  <pattern id={`ip-sketch-dots-${s.id}`} width="24" height="24" patternUnits="userSpaceOnUse">
                    <circle className="ip-sketch-dots" cx="12" cy="12" r="1.3" />
                  </pattern>
                </defs>
                <rect width={s.w} height={s.h} fill={`url(#ip-sketch-dots-${s.id})`} stroke="none" />
                {marks.map((m, i) => (
                  <MarkShape key={i} m={m} />
                ))}
              </svg>
              {marks.map((m, i) => {
                const p = badgeAt(m);
                return m.kind === "note" ? (
                  <span key={i} className="ip-sketch-note" data-testid="sketch-note" style={{ left: p.x, top: p.y }}>
                    {m.text}
                  </span>
                ) : (
                  <span key={i} className="ip-sketch-n" aria-hidden="true" style={{ left: p.x, top: p.y, transform: `translate(-50%, -50%) scale(${chrome})` }}>
                    {i + 1}
                  </span>
                );
              })}
              {!marks.length && <span className="ip-sketch-empty">Draw boxes for the parts of the screen, and write what goes in them with Note (4).</span>}
            </div>
          </div>
        );
      })}
    </>
  );
}

const defaultRender = (s: ScratchItem, items: readonly ScratchItem[]) => renderSketchImage(s, { items });
/** How long a sketch is left still before its thumbnail is drawn again (ms). */
export const SKETCH_THUMB_DELAY_MS = 300;

interface SketchThumbProps {
  sketch: ScratchItem;
  /** The scene the sketch is now (./sketchImage.ts `sketchScene`'s ops): a new one draws the image again. */
  sceneKey: string;
  have: { key: string; att: SketchAttachment } | undefined;
  render: () => Promise<SketchAttachment>;
  onDrawn: (key: string, att: SketchAttachment) => void;
}

/**
 * What Build sends, beside it: the sketch's image, drawn again once the sketch has been still for a moment. Nothing is
 * shown where the browser can't draw (Build then sends the words only).
 */
function SketchThumb({ sketch, sceneKey, have, render, onDrawn }: SketchThumbProps) {
  const live = useRef({ render, onDrawn });
  live.current = { render, onDrawn };
  const fresh = have?.key === sceneKey;
  useEffect(() => {
    if (fresh) return;
    let gone = false;
    const t = setTimeout(() => {
      live.current.render().then(
        (att) => {
          if (!gone) live.current.onDrawn(sceneKey, att);
        },
        () => undefined,
      );
    }, SKETCH_THUMB_DELAY_MS);
    return () => {
      gone = true;
      clearTimeout(t);
    };
  }, [sceneKey, fresh]);
  if (!have) return null;
  const n = have.att.blocks.length;
  const name = sketch.name ?? "the sketch";
  return (
    <span
      className="ip-thumb ip-sketch-thumb"
      data-testid="sketch-thumb"
      data-stale={fresh ? undefined : ""}
      title={`Build sends this picture of ${name}${n ? `, with its ${n} numbered block${n === 1 ? "" : "s"}` : ""}`}
    >
      <img src={have.att.image.src} alt={`What Build sends: ${name} as an image`} draggable={false} />
    </span>
  );
}
