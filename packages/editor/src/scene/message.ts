/**
 * The drawings in the message being written: what you draw goes in by itself, "Add to message" puts an older one back,
 * and sending empties it. The agent gets each one in words, with a picture of them all; the ones over a page go as marks
 * on it too (composer/marks.ts).
 */
import { DRAWN_HEAD, NOTE_COLORS, type Layer, type Scene, type ValueRef } from "@inspa/protocol";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { canvasScene } from "./canvasScene.js";
import { absOrigin, centreOf, GROUP_NAME, TEXT_SIZE, type Rect } from "./draw.js";
import { strokePath } from "./stroke.js";
import { applyOp, readScene } from "./yscene.js";

/** The colours a drawing can have. A page and a drawing's paper are light in both themes, so these don't change. */
export const INKS = [
  { name: "Black", hex: "#3a3932" }, // allow-raw-hex: an ink
  { name: "Red", hex: "#c2410c" }, // allow-raw-hex: an ink
  { name: "Blue", hex: "#1d4ed8" }, // allow-raw-hex: an ink
  { name: "Green", hex: "#15803d" }, // allow-raw-hex: an ink
  { name: "Violet", hex: "#6d28d9" }, // allow-raw-hex: an ink
] as const;

/** How thick a line can be, and how big words are. */
export const WIDTHS = [
  { name: "Thin", px: 1.5 },
  { name: "Medium", px: 2.5 },
  { name: "Thick", px: 6 },
] as const;
export const TEXT_SIZES = [
  { name: "Small", px: TEXT_SIZE },
  { name: "Medium", px: 20 },
  { name: "Large", px: 32 },
] as const;
/** A note's size, times its usual one. */
export const NOTE_SIZES = [
  { name: "Small", by: 0.7 },
  { name: "Medium", by: 1 },
  { name: "Large", by: 1.5 },
] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

export interface DrawingState {
  /** The top-level layers in the message, in the order they were added. */
  attached: readonly string[];
  /** The next drawing's colour. */
  ink: string;
  /** Its line's thickness, in canvas px, and whether a shape is filled. */
  width: number;
  filled: boolean;
  /** The size of the next words, in canvas px. */
  textSize: number;
  noteColor: NoteColor;
  noteSize: number;
  /** A drawing's look is open in the right panel. */
  styling: boolean;
}

export const drawings = createStore<DrawingState>(() => ({
  attached: [],
  ink: INKS[0].hex,
  width: 2.5,
  filled: false,
  textSize: TEXT_SIZE,
  noteColor: "yellow",
  noteSize: 1,
  styling: false,
}));
export const useDrawings = <T>(pick: (s: DrawingState) => T): T => useStore(drawings, pick);

/** The top-level layer `id` is in. */
export function rootOf(scene: Scene, id: string): string {
  let l = scene.layers[id];
  while (l?.parent && scene.layers[l.parent]) l = scene.layers[l.parent];
  return l?.id ?? id;
}

/** Puts the drawings `ids` are in into the message. */
export function attach(scene: Scene, ids: readonly string[]): void {
  drawings.setState((s) => ({ attached: [...new Set([...s.attached, ...ids.map((id) => rootOf(scene, id))])] }));
}

/** Puts only `id` into the message, while it is open alone. Returns what puts the others back, unless it was sent or changed since. */
export function attachAlone(id: string): () => void {
  const was = drawings.getState().attached;
  const only = [id];
  drawings.setState({ attached: only });
  return () => drawings.setState((s) => (s.attached === only ? { attached: [...new Set([...was, id])] } : s));
}

/** The attached drawings still on the canvas. */
export const attachedIn = (scene: Scene, ids: readonly string[]): string[] => ids.filter((id) => scene.layers[id] && !scene.layers[id]!.hidden);

/** What is drawn, by its own name, else the first words in it. */
export function drawingName(scene: Scene, l: Layer): string {
  if (l.kind !== "frame" || (l.name && l.name !== "Frame")) return l.name || l.kind;
  return wordsIn(scene, l.id) ?? "New screen";
}
function wordsIn(scene: Scene, id: string): string | undefined {
  for (const k of scene.children[id] ?? []) {
    const l = scene.layers[k];
    const text = l?.kind === "text" ? l.text.trim().split("\n")[0]!.slice(0, 40) : l ? wordsIn(scene, k) : undefined;
    if (text) return text;
  }
  return undefined;
}

const HEAD = `\n\n${DRAWN_HEAD}`;

/** What an arrow goes between, by name. */
function joins(scene: Scene, l: Layer): string {
  if (l.kind !== "arrow" && l.kind !== "line") return "";
  const end = (word: string, id: string | undefined) => {
    const t = id ? scene.layers[id] : undefined;
    if (!t) return "";
    const said = "text" in t && t.text.trim() ? t.text.replace(/\s+/g, " ").trim().slice(0, 40) : drawingName(scene, t);
    return ` ${word} "${said}"`;
  };
  return end("from", l.from) + end("to", l.to);
}

const valueOf = (v: ValueRef | undefined): string | undefined => (v && "value" in v ? v.value : v?.token);

/** How it looks, for the agent to match. */
function looksOf(l: Layer): string {
  const s = l.style;
  const looks = {
    color: l.kind === "text" ? valueOf(l.color) : l.kind === "note" ? (l.color ?? NOTE_COLORS[0]) : undefined,
    fontSize: l.kind === "text" ? valueOf(l.typeStyle) : undefined,
    fill: valueOf(s?.fill),
    stroke: valueOf(s?.stroke),
    strokeWidth: s?.strokeWidth,
    radius: valueOf(s?.radius),
    opacity: s?.opacity,
  };
  const said = Object.entries(looks).flatMap(([k, v]) => (v === undefined ? [] : [`${k} ${v}`]));
  return said.length ? `, ${said.join(", ")}` : "";
}

/** The drawings in words, after what you typed: one line each with its id, what is inside a drawn screen under it. */
export function drawnContext(scene: Scene, ids: readonly string[]): string {
  if (!ids.length) return "";
  const lines: string[] = [];
  const say = (id: string, depth: number) => {
    const l = scene.layers[id];
    if (!l || l.hidden) return;
    const { x, y, w, h } = l.box;
    const props = l.kind === "component" && l.props && Object.keys(l.props).length ? ` with ${JSON.stringify(l.props)}` : "";
    const what = l.kind === "component" ? `component ${l.component}${props}` : l.kind;
    const text = "text" in l && l.text ? `: "${l.text.replace(/\s+/g, " ").trim()}"` : "";
    lines.push(
      `${"  ".repeat(depth)}- ${drawingName(scene, l)} (${what}, ${Math.round(w)} × ${Math.round(h)} at ${Math.round(x)}, ${Math.round(y)}${looksOf(l)}) [${id}]${joins(scene, l)}${text}`,
    );
    for (const k of scene.children[id] ?? []) say(k, depth + 1);
  };
  for (const id of ids) say(id, 0);
  return `${HEAD}\n${lines.join("\n")}`;
}

function drawnLines(prompt: string): string[] {
  const at = prompt.indexOf(HEAD);
  if (at < 0) return [];
  const notes = prompt.slice(at + HEAD.length).split("\n\n")[0]!;
  return notes.split("\n").filter((l) => l.startsWith("- "));
}
/** How many drawings a sent message had. */
export const drawnIn = (prompt: string): number => drawnLines(prompt).length;
/** Which drawings a sent message had. */
export const drawnIds = (prompt: string): string[] => drawnLines(prompt).flatMap((l) => /, -?\d+[^[\]]*\) \[([^\]]+)\]/.exec(l)?.[1] ?? []);

/** The words are about a drawing itself ("make the sketch wider"), not about the page it is over ("like my sketch"). */
export const saysDrawing = (words: string): boolean =>
  /\b(?:draw|redraw|drawings?|sketch(?:es)?|doodles?|wireframes?)\b/i.test(words) &&
  !/\b(?:like|from|match(?:es|ing)?|follow(?:s|ing)?|per|using|use|based on|build|implement|real)\b/i.test(words);

/** After the message went: the drawings leave it, and a drawn screen shows it was used (no undo step of its own). */
export function drawingsSent(ids: readonly string[]): void {
  drawings.setState({ attached: [] });
  const { doc } = canvasScene();
  const { layers } = readScene(doc);
  const used = ids.filter((id) => layers[id]?.kind === "frame" && !layers[id]!.used);
  if (used.length) doc.transact(() => used.forEach((id) => applyOp(doc, { op: "update", id, patch: { used: true } }, "draw-sent")), "draw-sent");
}

const PAD = 24;
/** The longest side of the picture, in px. */
const MAX = 1600;

/** The drawings as a picture (PNG, base64), or null where there is nothing to draw on. */
export function drawingPicture(scene: Scene, ids: readonly string[]): { mediaType: string; data: string; name: string } | null {
  const boxes = ids.flatMap((id): Rect[] => {
    const l = scene.layers[id];
    return l ? [{ x: l.box.x, y: l.box.y, w: l.box.w, h: l.box.h }] : [];
  });
  if (!boxes.length) return null;
  const x0 = Math.min(...boxes.map((b) => b.x)) - PAD;
  const y0 = Math.min(...boxes.map((b) => b.y)) - PAD;
  const w = Math.max(...boxes.map((b) => b.x + b.w)) + PAD - x0;
  const h = Math.max(...boxes.map((b) => b.y + b.h)) + PAD - y0;
  const scale = Math.min(2, MAX / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const c = canvas.getContext("2d");
  if (!c) return null;
  // allow-raw-hex: the picture's own paper
  c.fillStyle = "#ffffff";
  c.fillRect(0, 0, canvas.width, canvas.height);
  c.setTransform(scale, 0, 0, scale, -x0 * scale, -y0 * scale);
  c.lineCap = "round";
  c.lineJoin = "round";
  const colour = (v: ValueRef | undefined, otherwise: string) => (v && "value" in v ? v.value : v ? INKS[0].hex : otherwise);
  const draw = (id: string) => {
    const l = scene.layers[id];
    if (!l || l.hidden) return;
    const o = absOrigin(scene, id);
    const b = l.box;
    c.save();
    c.translate(o.x, o.y);
    if (b.rotation) {
      const m = centreOf({ ...b, x: 0, y: 0 });
      c.translate(m.x, m.y);
      c.rotate((b.rotation * Math.PI) / 180);
      c.translate(-m.x, -m.y);
    }
    c.globalAlpha = l.style?.opacity ?? 1;
    c.lineWidth = l.style?.strokeWidth ?? 1.5;
    c.strokeStyle = colour(l.style?.stroke, "transparent");
    // allow-raw-hex: the sticky note in the picture
    c.fillStyle = l.kind === "note" ? "#fde9a8" : l.style?.fill && "value" in l.style.fill ? l.style.fill.value : "transparent";
    c.beginPath();
    if (l.kind === "ellipse") c.ellipse(b.w / 2, b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
    else if (l.kind === "pencil") c.stroke(new Path2D(strokePath(l.points)));
    else if (l.kind === "line" || l.kind === "arrow") {
      l.points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      if (l.kind === "arrow") for (const p of arrowHead(l.points, l.style?.strokeWidth)) c.lineTo(p[0], p[1]);
    } else c.rect(0, 0, b.w, b.h);
    const bare = l.kind === "text" || l.kind === "pencil" || (l.kind === "frame" && l.name === GROUP_NAME);
    if (!bare) {
      if (l.kind !== "line" && l.kind !== "arrow") c.fill();
      if (l.kind === "frame" || l.kind === "component") c.strokeStyle = INKS[0].hex;
      c.stroke();
    }
    const words = l.kind === "text" || l.kind === "note" ? l.text : l.kind === "component" ? l.component : "";
    if (words) {
      c.fillStyle = l.kind === "text" ? colour(l.color, INKS[0].hex) : INKS[0].hex;
      const type = l.kind === "text" && l.typeStyle && "value" in l.typeStyle ? Number.parseFloat(l.typeStyle.value) : Number.NaN;
      const size = type || (l.kind === "note" ? 14 * (l.scale ?? 1) : TEXT_SIZE);
      c.font = `${size}px sans-serif`;
      c.textBaseline = "top";
      const inset = l.kind === "text" ? 0 : size * 0.6;
      words.split("\n").forEach((line, i) => c.fillText(line, inset, inset + i * size * 1.35));
    }
    c.restore();
    for (const k of scene.children[id] ?? []) draw(k);
  };
  for (const id of ids) draw(id);
  const data = canvas.toDataURL("image/png").split(",")[1];
  return data ? { mediaType: "image/png", data, name: "drawing.png" } : null;
}

/** An arrow's head at the second point, open, turned the way the arrow goes. */
export function arrowHead(
  [a, b]: readonly [readonly [number, number], readonly [number, number]],
  width = 2.5,
): [[number, number], [number, number], [number, number]] {
  const turn = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const at = (by: number): [number, number] => [b[0] - 5 * width * Math.cos(turn + by), b[1] - 5 * width * Math.sin(turn + by)];
  return [at(0.5), [b[0], b[1]], at(-0.5)];
}
