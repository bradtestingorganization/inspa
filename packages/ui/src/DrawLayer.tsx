/**
 * Draw on the page (#734): a layer over the live screen where the designer sketches freehand
 * strokes, boxes, arrows and text notes, plus its toolbar. The marks stay on the screen until the
 * prompt is sent; with the tool off the layer lets clicks through to the app. The pure parts
 * (gestures, hit-testing, undo) are in @inspa/editor's overlay/drawModel.ts; this file also paints the marks onto the
 * screenshot that goes with the prompt (`annotateScreenshot`).
 */
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { arrowFrom, arrowHead, badgeAt, boxFrom, DRAW_TOOLS, MAX_NOTE_TEXT, penFrom, type DrawTool, type Mark, type Point } from "@inspa/editor";
import { MAX_IMAGE_BYTES, type PromptImage } from "./images.js";

/** The marks' colour: on purpose not a theme colour, so it reads on any app. */
export const DRAW_COLOR = "#e5484d";
const STROKE = 3;

export interface DrawLayerProps {
  /** The frame's logical size and zoom transform (`frameLayout(…).frame`), like the mock overlay. */
  frameStyle: CSSProperties;
  marks: Mark[];
  /** True while the Draw tool is on: the layer takes the pointer. Off: marks show, clicks go to the app. */
  active: boolean;
  tool: DrawTool;
  onTool: (t: DrawTool) => void;
  onAdd: (m: Mark) => void;
  onUndo: () => void;
  onRedo: () => void;
  onClear: () => void;
  onDone: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

type Draft = { kind: "pen"; points: Point[] } | { kind: "box" | "arrow"; from: Point; to: Point };

function MarkShape({ m }: { m: Mark | Draft }) {
  if (m.kind === "pen") return <polyline points={m.points.map((p) => `${p.x},${p.y}`).join(" ")} />;
  if (m.kind === "box") {
    if ("from" in m) {
      const b = boxFrom(m.from, m.to);
      return b ? <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={4} /> : null;
    }
    return <rect x={m.x} y={m.y} width={m.w} height={m.h} rx={4} />;
  }
  if (m.kind === "arrow") {
    const [a, b] = arrowHead(m.from, m.to);
    return (
      <g>
        <line x1={m.from.x} y1={m.from.y} x2={m.to.x} y2={m.to.y} />
        <polyline points={`${a.x},${a.y} ${m.to.x},${m.to.y} ${b.x},${b.y}`} />
      </g>
    );
  }
  return null;
}

export function DrawLayer(p: DrawLayerProps) {
  const layer = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [noteAt, setNoteAt] = useState<Point | null>(null);
  const [noteText, setNoteText] = useState("");
  const noteRef = useRef<HTMLInputElement>(null);

  // Esc exits the tool (first it closes an open note field), before the editor's own Esc
  // (clear the selection, back to the canvas) sees it.
  const done = useRef(p.onDone);
  done.current = p.onDone;
  const noteOpen = useRef(false);
  noteOpen.current = !!noteAt;
  useEffect(() => {
    if (!p.active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if ((e.target as HTMLElement | null)?.closest?.("[role=dialog]")) return;
      e.preventDefault();
      e.stopPropagation();
      if (noteOpen.current) {
        setNoteAt(null);
        setNoteText("");
      } else done.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [p.active]);
  useEffect(() => {
    if (!p.active) {
      setDraft(null);
      setNoteAt(null);
      setNoteText("");
    }
  }, [p.active]);
  useEffect(() => {
    if (noteAt) noteRef.current?.focus();
  }, [noteAt]);

  const toLocal = (e: { clientX: number; clientY: number }): Point => {
    const el = layer.current!;
    const r = el.getBoundingClientRect();
    const scale = el.offsetWidth ? r.width / el.offsetWidth : 1;
    const s = scale > 0 ? scale : 1;
    return { x: Math.round(((e.clientX - r.left) / s) * 10) / 10, y: Math.round(((e.clientY - r.top) / s) * 10) / 10 };
  };

  const commitNote = () => {
    const text = noteText.trim().slice(0, MAX_NOTE_TEXT);
    if (noteAt && text) p.onAdd({ kind: "note", at: noteAt, text });
    setNoteAt(null);
    setNoteText("");
  };

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!p.active || e.button !== 0 || (e.target as HTMLElement).closest(".ip-draw-note-input")) return;
    e.preventDefault();
    const at = toLocal(e);
    if (p.tool === "note") {
      if (noteAt) commitNote();
      setNoteAt(at);
      return;
    }
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* not supported (tests) */
    }
    setDraft(p.tool === "pen" ? { kind: "pen", points: [at] } : { kind: p.tool, from: at, to: at });
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draft) return;
    const at = toLocal(e);
    setDraft((d) => (!d ? d : d.kind === "pen" ? { ...d, points: [...d.points, at] } : { ...d, to: at }));
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draft) return;
    const at = toLocal(e);
    const d = draft;
    setDraft(null);
    const mark = d.kind === "pen" ? penFrom([...d.points, at]) : d.kind === "box" ? boxFrom(d.from, at) : arrowFrom(d.from, at);
    if (mark) p.onAdd(mark);
  };

  return (
    <>
      <div
        ref={layer}
        className={`ip-draw-layer${p.active ? " ip-draw-layer--active" : ""}`}
        style={p.frameStyle}
        data-testid="draw-layer"
        data-tool={p.active ? p.tool : undefined}
        data-marks={p.marks.length}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => setDraft(null)}
      >
        <svg className="ip-draw-svg" aria-hidden width="100%" height="100%">
          <g fill="none" stroke={DRAW_COLOR} strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round">
            {p.marks.map((m, i) => (
              <MarkShape key={i} m={m} />
            ))}
            {draft && <MarkShape m={draft} />}
          </g>
        </svg>
        {p.marks.map((m, i) => {
          const at = badgeAt(m);
          return m.kind === "note" ? (
            <div key={i} className="ip-draw-note" style={{ left: at.x, top: at.y }} data-testid="draw-note">
              <span className="ip-draw-badge">{i + 1}</span> {m.text}
            </div>
          ) : (
            <span key={i} className="ip-draw-badge ip-draw-badge--mark" style={{ left: at.x, top: at.y }} aria-hidden>
              {i + 1}
            </span>
          );
        })}
        {noteAt && (
          <input
            ref={noteRef}
            className="ip-draw-note-input"
            style={{ left: noteAt.x, top: noteAt.y }}
            aria-label="Note text"
            placeholder="Type a note, Enter to place it"
            maxLength={MAX_NOTE_TEXT}
            value={noteText}
            onChange={(e) => setNoteText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitNote();
              }
            }}
            onBlur={commitNote}
          />
        )}
      </div>
      {p.active && (
        <div className="ip-draw-bar" role="toolbar" aria-label="Draw on the page" data-testid="draw-bar">
          {DRAW_TOOLS.map((t) => (
            <button key={t.id} type="button" className="ip-toggle" aria-pressed={p.tool === t.id} title={t.title} onClick={() => p.onTool(t.id)}>
              {t.label}
            </button>
          ))}
          <span className="ip-draw-sep" aria-hidden />
          <button type="button" className="ip-toggle" onClick={p.onUndo} disabled={!p.canUndo} title="Undo the last mark (⌘Z / Ctrl+Z)">
            Undo
          </button>
          <button type="button" className="ip-toggle" onClick={p.onRedo} disabled={!p.canRedo} title="Redo (⇧⌘Z / Ctrl+Shift+Z)">
            Redo
          </button>
          <button type="button" className="ip-toggle" onClick={p.onClear} disabled={!p.marks.length && !p.canRedo}>
            Clear
          </button>
          <button type="button" className="ip-toggle ip-draw-done" onClick={p.onDone} title="Stop drawing; the marks stay until you send (Esc)">
            Done
          </button>
        </div>
      )}
    </>
  );
}

/* ---------- The annotated screenshot ---------- */

type Ctx2D = Pick<
  CanvasRenderingContext2D,
  "beginPath" | "moveTo" | "lineTo" | "stroke" | "strokeRect" | "fillRect" | "fillText" | "measureText" | "arc" | "fill" | "save" | "restore"
> & {
  strokeStyle: unknown;
  fillStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  font: string;
  textBaseline: CanvasTextBaseline;
  textAlign: CanvasTextAlign;
};

/** Paint the marks (with their numbers) on a 2D canvas, in the marks' own coordinates. */
export function paintMarks(ctx: Ctx2D, marks: readonly Mark[]): void {
  ctx.save();
  ctx.strokeStyle = DRAW_COLOR;
  ctx.lineWidth = STROKE;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const line = (pts: Point[]) => {
    ctx.beginPath();
    pts.forEach((pt, i) => (i ? ctx.lineTo(pt.x, pt.y) : ctx.moveTo(pt.x, pt.y)));
    ctx.stroke();
  };
  ctx.font = "bold 12px system-ui, sans-serif";
  ctx.textBaseline = "middle";
  marks.forEach((m, i) => {
    if (m.kind === "pen") line(m.points);
    else if (m.kind === "box") ctx.strokeRect(m.x, m.y, m.w, m.h);
    else if (m.kind === "arrow") {
      const [a, b] = arrowHead(m.from, m.to);
      line([m.from, m.to]);
      line([a, m.to, b]);
    }
    const at = badgeAt(m);
    if (m.kind === "note") {
      const w = Math.min(320, ctx.measureText(m.text).width + 34);
      ctx.fillStyle = "#fff8c5";
      ctx.fillRect(at.x, at.y, w, 22);
      ctx.strokeRect(at.x, at.y, w, 22);
      ctx.fillStyle = "#1f2328";
      ctx.textAlign = "left";
      ctx.fillText(m.text, at.x + 26, at.y + 11, w - 30);
    }
    ctx.fillStyle = DRAW_COLOR;
    ctx.beginPath();
    ctx.arc(at.x + 11, at.y + 11, 10, 0, 2 * Math.PI);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.fillText(String(i + 1), at.x + 11, at.y + 11);
  });
  ctx.restore();
}

/**
 * The screenshot that goes with the prompt: the screen as the designer sees it (the server's
 * full-page shot, cropped at the frame's scroll position and size) with the marks painted on.
 */
export async function annotateScreenshot(
  shot: Blob,
  marks: readonly Mark[],
  view: { scrollX: number; scrollY: number; width: number; height: number },
): Promise<PromptImage> {
  const bitmap = await createImageBitmap(shot);
  // The server shoots at deviceScaleFactor 1, so image pixels are CSS pixels.
  const width = Math.max(1, Math.round(Math.min(view.width || bitmap.width, bitmap.width)));
  const height = Math.max(1, Math.round(view.height || Math.min(bitmap.height, 2000)));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't draw the screenshot");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, -Math.round(view.scrollX), -Math.round(view.scrollY));
  bitmap.close?.();
  paintMarks(ctx, marks);
  let src = canvas.toDataURL("image/png");
  let mediaType: PromptImage["mediaType"] = "image/png";
  // Base64 is 4/3 of the bytes: fall back to JPEG for a huge screen.
  if ((src.length * 3) / 4 > MAX_IMAGE_BYTES) {
    src = canvas.toDataURL("image/jpeg", 0.85);
    mediaType = "image/jpeg";
  }
  const data = src.slice(src.indexOf(",") + 1);
  return { mediaType, src, data, name: mediaType === "image/png" ? "drawing.png" : "drawing.jpg" };
}
