/**
 * The sketch as a picture (competitor audit gap 1, change list H3): Build sends the drawing itself, not only its words.
 *
 * - {@link sketchScene}: a sketch (and the reference images placed on it in Scratch) as a list of drawn primitives, in
 *   the sketch's own coordinates, with the output size. Pure; the snapshot of what is drawn is unit-tested.
 * - {@link sketchBlockList}: the closed shapes as structured text (number, label, where), numbered as the image's
 *   badges and as `sketchPrompt`'s "block N".
 * - {@link paintSketch}: paints a scene on a 2D context (the paper, the images, the marks, the notes, the numbers).
 * - {@link renderSketchImage}: paints it on a canvas and returns the PNG (JPEG if a PNG would be too big) as a
 *   {@link PromptImage}, as Draw on the page's annotated screenshot does (DrawLayer.tsx).
 */
import { arrowHead, type Mark, type Point, type Rect } from "@inspa/editor";
import { MAX_IMAGE_BYTES, type PromptImage } from "./images.js";
import type { ScratchItem } from "./scratchModel.js";
import { isSketch, SKETCH_NOTE, sketchShapes } from "./sketchCanvasModel.js";

/** The longest side of the sent image, in px: enough to read the notes, small enough for the agent's image input. */
export const SKETCH_IMAGE_MAX = 1600;
/** The paper and pencil, as on the canvas (canvas-sketch.css): the image is the same in either theme. */
export const SKETCH_PAPER = "#fffdf6";
export const SKETCH_INK = "#26231f";
export const SKETCH_DOTS = "#d9d2c3";
const DOT_STEP = 24;
const STROKE = 2.5;
const BADGE_R = 13;

export type SketchOp =
  | { op: "paper"; w: number; h: number }
  | { op: "image"; name: string; x: number; y: number; w: number; h: number }
  | { op: "line"; points: Point[] }
  | { op: "rect"; x: number; y: number; w: number; h: number }
  | { op: "note"; x: number; y: number; text: string }
  | { op: "badge"; x: number; y: number; n: number };

export interface SketchScene {
  /** The image's size in px, and the scale from the sketch's coordinates to it. */
  width: number;
  height: number;
  scale: number;
  ops: SketchOp[];
}

/** One closed shape as structured text: its number on the image, its label, and where it is (% of the sketch). */
export interface SketchBlockInfo {
  n: number;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What Build sends with a sketch: the picture and its blocks. */
export interface SketchAttachment {
  image: PromptImage;
  blocks: SketchBlockInfo[];
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The reference images placed on the sketch in Scratch (overlapping its frame), in the sketch's coordinates, oldest first. */
export function sketchReferences(items: readonly ScratchItem[], s: ScratchItem): Array<{ name: string; x: number; y: number; w: number; h: number }> {
  return items.filter((i) => i.kind === "image" && i.image && overlaps(i, s)).map((i) => ({ name: i.image!, x: i.x - s.x, y: i.y - s.y, w: i.w, h: i.h }));
}

function markOps(m: Mark): SketchOp[] {
  if (m.kind === "pen") return [{ op: "line", points: m.points }];
  if (m.kind === "box") return [{ op: "rect", x: m.x, y: m.y, w: m.w, h: m.h }];
  if (m.kind === "arrow") {
    const [a, b] = arrowHead(m.from, m.to, 16);
    return [
      { op: "line", points: [m.from, m.to] },
      { op: "line", points: [a, m.to, b] },
    ];
  }
  return [{ op: "note", x: m.at.x, y: m.at.y, text: m.text }];
}

/**
 * The sketch as drawn primitives: the dotted paper, the reference images on it, the marks in the order they were drawn,
 * then a number on each closed shape (top to bottom, as `sketchPrompt`'s blocks). The scale keeps the longest side at
 * most `max` px (never enlarged).
 */
export function sketchScene(s: ScratchItem, items: readonly ScratchItem[] = [], max = SKETCH_IMAGE_MAX): SketchScene {
  const scale = Math.min(1, max / Math.max(1, s.w, s.h));
  const ops: SketchOp[] = [{ op: "paper", w: s.w, h: s.h }];
  for (const r of sketchReferences(items, s)) ops.push({ op: "image", ...r });
  for (const m of s.marks ?? []) ops.push(...markOps(m));
  sketchShapes(s).forEach(({ rect }, i) => ops.push({ op: "badge", x: rect.x, y: rect.y, n: i + 1 }));
  return { width: Math.max(1, Math.round(s.w * scale)), height: Math.max(1, Math.round(s.h * scale)), scale, ops };
}

const pct = (v: number, of: number) => Math.round((v / Math.max(1, of)) * 100);

/** The closed shapes as structured text, numbered as on the image. */
export function sketchBlockList(s: ScratchItem): SketchBlockInfo[] {
  return sketchShapes(s).map(({ rect, label }, i) => ({ n: i + 1, label, x: pct(rect.x, s.w), y: pct(rect.y, s.h), w: pct(rect.w, s.w), h: pct(rect.h, s.h) }));
}

/** What `paintSketch` uses of a 2D context (a recording fake in tests). */
export type SketchCtx = Pick<
  CanvasRenderingContext2D,
  "save" | "restore" | "scale" | "beginPath" | "moveTo" | "lineTo" | "stroke" | "strokeRect" | "fillRect" | "fillText" | "arc" | "fill" | "drawImage"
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

/** Paint a scene. `images` holds the reference images by name; one that isn't there (it didn't load) is left out. */
export function paintSketch(ctx: SketchCtx, scene: SketchScene, images: ReadonlyMap<string, CanvasImageSource> = new Map()): void {
  ctx.save();
  ctx.scale(scene.scale, scene.scale);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const o of scene.ops) {
    if (o.op === "paper") {
      ctx.fillStyle = SKETCH_PAPER;
      ctx.fillRect(0, 0, o.w, o.h);
      ctx.fillStyle = SKETCH_DOTS;
      for (let y = DOT_STEP / 2; y < o.h; y += DOT_STEP) for (let x = DOT_STEP / 2; x < o.w; x += DOT_STEP) ctx.fillRect(x - 1, y - 1, 2, 2);
    } else if (o.op === "image") {
      const img = images.get(o.name);
      if (img) ctx.drawImage(img, o.x, o.y, o.w, o.h);
    } else if (o.op === "line") {
      ctx.strokeStyle = SKETCH_INK;
      ctx.lineWidth = STROKE;
      ctx.beginPath();
      o.points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.stroke();
    } else if (o.op === "rect") {
      ctx.strokeStyle = SKETCH_INK;
      ctx.lineWidth = STROKE;
      ctx.strokeRect(o.x, o.y, o.w, o.h);
    } else if (o.op === "note") {
      ctx.fillStyle = SKETCH_INK;
      ctx.font = `600 ${SKETCH_NOTE.size}px system-ui, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(o.text, o.x, o.y);
    } else {
      ctx.fillStyle = SKETCH_INK;
      ctx.beginPath();
      ctx.arc(o.x, o.y, BADGE_R, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = SKETCH_PAPER;
      ctx.font = "700 14px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(o.n), o.x, o.y);
    }
  }
  ctx.restore();
}

/** A stored Scratch reference image, decoded for drawing (`/api/scratch/images/<name>`). */
async function loadScratchImage(name: string): Promise<CanvasImageSource> {
  const res = await fetch(`/api/scratch/images/${encodeURIComponent(name)}`);
  if (!res.ok) throw new Error(`${res.status}`);
  return createImageBitmap(await res.blob());
}

export interface RenderSketchOptions {
  /** Every Scratch item (for the reference images on the sketch). */
  items?: readonly ScratchItem[];
  /** Load a reference image by its stored name (tests); default: the server's Scratch image route. */
  loadImage?: (name: string) => Promise<CanvasImageSource>;
  /** Make the canvas (tests); default: `document.createElement("canvas")`. */
  createCanvas?: () => HTMLCanvasElement;
}

/** Render a sketch to the image Build sends. Throws when the browser can't draw (no 2D canvas). */
export async function renderSketchImage(s: ScratchItem, o: RenderSketchOptions = {}): Promise<SketchAttachment> {
  if (!isSketch(s)) throw new Error("Not a sketch");
  const scene = sketchScene(s, o.items ?? []);
  const load = o.loadImage ?? loadScratchImage;
  const images = new Map<string, CanvasImageSource>();
  await Promise.all(
    scene.ops.map(async (op) => {
      if (op.op !== "image" || images.has(op.name)) return;
      try {
        images.set(op.name, await load(op.name));
      } catch {
        /* a reference image that doesn't load is left out of the picture */
      }
    }),
  );
  const canvas = o.createCanvas ? o.createCanvas() : document.createElement("canvas");
  canvas.width = scene.width;
  canvas.height = scene.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't draw the sketch");
  paintSketch(ctx, scene, images);
  let src = canvas.toDataURL("image/png");
  let mediaType: PromptImage["mediaType"] = "image/png";
  // Base64 is 4/3 of the bytes: a sketch with big photos on it goes as JPEG.
  if ((src.length * 3) / 4 > MAX_IMAGE_BYTES) {
    src = canvas.toDataURL("image/jpeg", 0.85);
    mediaType = "image/jpeg";
  }
  const data = src.slice(src.indexOf(",") + 1);
  const base = (s.name?.trim() || "sketch").replace(/[^\w-]+/g, "-").toLowerCase() || "sketch";
  return { image: { mediaType, src, data, name: `${base}.${mediaType === "image/png" ? "png" : "jpg"}` }, blocks: sketchBlockList(s) };
}
